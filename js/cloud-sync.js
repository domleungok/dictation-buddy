/**
 * Dictation Buddy · Firebase Auth & Cloud Firestore Real-Time Sync Engine
 * Provides per-parent Google / Email Sign-In and real-time bidirectional sync
 * across Web browsers, iOS/Android installed PWAs, and multiple devices.
 */

import { getEffectiveFirebaseConfig } from './firebase-config.js';

const FB_VERSION = '10.14.1';
const FB_BASE = `https://www.gstatic.com/firebasejs/${FB_VERSION}`;

export class CloudSyncManager {
  constructor() {
    this.sdk = null;
    this.app = null;
    this.auth = null;
    this.db = null;
    this.user = null;
    this.unsubscribers = [];
    this.authUnsub = null;
    this.initialized = false;
    this.lastSyncedAt = null;

    // Callbacks registered by app.js
    this.onAuthChange = null;
    this.onListsSnapshot = null;
    this.onMistakesSnapshot = null;
    this.onPrefsSnapshot = null;
    this.onStatusChange = null;
  }

  emitStatus(status) {
    if (status === 'synced') {
      this.lastSyncedAt = Date.now();
    }
    if (this.onStatusChange) {
      this.onStatusChange(status, this.lastSyncedAt);
    }
  }

  async init() {
    const config = getEffectiveFirebaseConfig();
    if (!config) {
      this.initialized = false;
      this.emitStatus('unconfigured');
      return false;
    }

    try {
      this.emitStatus('connecting');
      const [appMod, authMod, fsMod] = await Promise.all([
        import(`${FB_BASE}/firebase-app.js`),
        import(`${FB_BASE}/firebase-auth.js`),
        import(`${FB_BASE}/firebase-firestore.js`),
      ]);
      this.sdk = { appMod, authMod, fsMod };

      const existing = appMod.getApps();
      if (existing.length > 0) {
        this.app = existing[0];
      } else {
        this.app = appMod.initializeApp(config);
      }

      this.auth = authMod.getAuth(this.app);

      // Enable IndexedDB offline persistence + multi-tab sync for PWA reliability
      try {
        this.db = fsMod.initializeFirestore(this.app, {
          localCache: fsMod.persistentLocalCache({
            tabManager: fsMod.persistentMultipleTabManager(),
          }),
        });
      } catch {
        this.db = fsMod.getFirestore(this.app);
      }

      this.initialized = true;

      // Complete any mobile PWA redirect sign-in cleanly
      authMod.getRedirectResult(this.auth).catch(() => {});

      if (this.authUnsub) this.authUnsub();
      this.authUnsub = authMod.onAuthStateChanged(this.auth, (user) => {
        this.user = user || null;
        this.detachDataListeners();
        if (this.user) {
          this.touchUserProfile(this.user).catch(() => {});
          this.attachDataListeners(this.user.uid);
          this.emitStatus('synced');
        } else {
          this.emitStatus('signed_out');
        }
        if (this.onAuthChange) this.onAuthChange(this.user);
      });

      return true;
    } catch (err) {
      console.warn('Firebase initialization failed:', err);
      this.initialized = false;
      this.emitStatus('error');
      return false;
    }
  }

  isSignedIn() {
    return Boolean(this.initialized && this.user);
  }

  async touchUserProfile(user) {
    if (!this.db || !user) return;
    const { doc, setDoc } = this.sdk.fsMod;
    await setDoc(
      doc(this.db, 'users', user.uid),
      {
        displayName: user.displayName || user.email?.split('@')[0] || 'Parent',
        email: user.email || '',
        updatedAt: Date.now(),
      },
      { merge: true }
    );
  }

  attachDataListeners(uid) {
    this.detachDataListeners();
    if (!this.db || !this.sdk) return;
    const { collection, doc, onSnapshot } = this.sdk.fsMod;

    // 1. Word Lists real-time listener
    const listsRef = collection(this.db, 'users', uid, 'lists');
    const unsubLists = onSnapshot(
      listsRef,
      (snap) => {
        const remoteLists = [];
        snap.forEach((d) => {
          const data = d.data();
          if (data && Array.isArray(data.items)) {
            remoteLists.push({ ...data, id: data.id || d.id });
          }
        });
        remoteLists.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        this.emitStatus('synced');
        if (this.onListsSnapshot) {
          this.onListsSnapshot(remoteLists, { fromCache: snap.metadata.fromCache });
        }
      },
      (err) => {
        console.warn('Firestore lists snapshot error:', err);
        this.emitStatus('error');
      }
    );

    // 2. Mistakes real-time listener
    const mistakesRef = collection(this.db, 'users', uid, 'mistakes');
    const unsubMistakes = onSnapshot(
      mistakesRef,
      (snap) => {
        const remoteMistakes = [];
        snap.forEach((d) => {
          const data = d.data();
          if (data && data.text) {
            remoteMistakes.push({ ...data, id: data.id || d.id });
          }
        });
        remoteMistakes.sort((a, b) => (b.lastWrongAt || 0) - (a.lastWrongAt || 0));
        this.emitStatus('synced');
        if (this.onMistakesSnapshot) {
          this.onMistakesSnapshot(remoteMistakes, { fromCache: snap.metadata.fromCache });
        }
      },
      (err) => {
        console.warn('Firestore mistakes snapshot error:', err);
      }
    );

    // 3. Preferences real-time listener
    const prefsRef = doc(this.db, 'users', uid, 'prefs', 'settings');
    const unsubPrefs = onSnapshot(
      prefsRef,
      (snap) => {
        if (snap.exists() && this.onPrefsSnapshot) {
          this.onPrefsSnapshot(snap.data());
        }
      },
      () => {}
    );

    this.unsubscribers = [unsubLists, unsubMistakes, unsubPrefs];
  }

  detachDataListeners() {
    this.unsubscribers.forEach((fn) => {
      try {
        fn();
      } catch {}
    });
    this.unsubscribers = [];
  }

  async signInWithGoogle() {
    if (!this.initialized) {
      const ok = await this.init();
      if (!ok) throw new Error('Firebase is not configured');
    }
    const { GoogleAuthProvider, signInWithPopup, signInWithRedirect } = this.sdk.authMod;
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });

    try {
      const res = await signInWithPopup(this.auth, provider);
      return res.user;
    } catch (err) {
      // Fallback to redirect inside standalone iOS/mobile PWAs where popups are blocked
      if (
        err?.code === 'auth/popup-blocked' ||
        err?.code === 'auth/operation-not-supported-in-this-environment'
      ) {
        await signInWithRedirect(this.auth, provider);
        return null;
      }
      throw err;
    }
  }

  async signInWithEmail(email, password) {
    if (!this.initialized) {
      const ok = await this.init();
      if (!ok) throw new Error('Firebase is not configured');
    }
    const { signInWithEmailAndPassword } = this.sdk.authMod;
    const res = await signInWithEmailAndPassword(this.auth, email.trim(), password);
    return res.user;
  }

  async registerWithEmail(email, password) {
    if (!this.initialized) {
      const ok = await this.init();
      if (!ok) throw new Error('Firebase is not configured');
    }
    const { createUserWithEmailAndPassword } = this.sdk.authMod;
    const res = await createUserWithEmailAndPassword(this.auth, email.trim(), password);
    return res.user;
  }

  async signOutUser() {
    if (!this.auth || !this.sdk) return;
    this.detachDataListeners();
    await this.sdk.authMod.signOut(this.auth);
    this.user = null;
    this.emitStatus('signed_out');
  }

  async pushList(list) {
    if (!this.isSignedIn() || !list?.id) return;
    this.emitStatus('syncing');
    const { doc, setDoc } = this.sdk.fsMod;
    await setDoc(doc(this.db, 'users', this.user.uid, 'lists', list.id), {
      id: list.id,
      title: list.title,
      lang: list.lang,
      speakPunctuation: Boolean(list.speakPunctuation),
      items: list.items,
      createdAt: list.createdAt || Date.now(),
      updatedAt: list.updatedAt || Date.now(),
    });
    this.emitStatus('synced');
  }

  async removeList(listId) {
    if (!this.isSignedIn() || !listId) return;
    this.emitStatus('syncing');
    const { doc, deleteDoc } = this.sdk.fsMod;
    await deleteDoc(doc(this.db, 'users', this.user.uid, 'lists', listId));
    this.emitStatus('synced');
  }

  async pushMistake(mistake) {
    if (!this.isSignedIn() || !mistake?.id) return;
    this.emitStatus('syncing');
    const { doc, setDoc } = this.sdk.fsMod;
    await setDoc(doc(this.db, 'users', this.user.uid, 'mistakes', mistake.id), {
      id: mistake.id,
      text: mistake.text,
      lang: mistake.lang,
      sourceList: mistake.sourceList || '',
      wrongCount: mistake.wrongCount || 1,
      mastered: Boolean(mistake.mastered),
      note: mistake.note || '',
      lastWrongAt: mistake.lastWrongAt || Date.now(),
    });
    this.emitStatus('synced');
  }

  async removeMistake(mistakeId) {
    if (!this.isSignedIn() || !mistakeId) return;
    this.emitStatus('syncing');
    const { doc, deleteDoc } = this.sdk.fsMod;
    await deleteDoc(doc(this.db, 'users', this.user.uid, 'mistakes', mistakeId));
    this.emitStatus('synced');
  }

  async pushPrefs(prefs) {
    if (!this.isSignedIn() || !prefs) return;
    const { doc, setDoc } = this.sdk.fsMod;
    await setDoc(
      doc(this.db, 'users', this.user.uid, 'prefs', 'settings'),
      {
        uiLang: prefs.uiLang || 'zh-HK',
        mode: prefs.mode || 'paper',
        lang: prefs.lang || 'zh-HK',
        speakPunctuation: Boolean(prefs.speakPunctuation),
        rate: Number(prefs.rate) || 0.85,
        repeatCount: Number(prefs.repeatCount) || 2,
        pauseSeconds: Number(prefs.pauseSeconds) || 7,
        shuffle: Boolean(prefs.shuffle),
        strictPunctuation: Boolean(prefs.strictPunctuation),
        caseSensitive: Boolean(prefs.caseSensitive),
        updatedAt: Date.now(),
      },
      { merge: true }
    );
  }

  /**
   * Push full local state (e.g., on first login or manual Sync Now) using Firestore writeBatch.
   */
  async syncAllToCloud(lists, mistakes, prefs) {
    if (!this.isSignedIn()) return;
    this.emitStatus('syncing');
    const { writeBatch, doc } = this.sdk.fsMod;
    const batch = writeBatch(this.db);
    const uid = this.user.uid;

    for (const list of lists) {
      if (!list?.id) continue;
      batch.set(doc(this.db, 'users', uid, 'lists', list.id), {
        id: list.id,
        title: list.title,
        lang: list.lang,
        speakPunctuation: Boolean(list.speakPunctuation),
        items: list.items,
        createdAt: list.createdAt || Date.now(),
        updatedAt: list.updatedAt || Date.now(),
      });
    }

    for (const m of mistakes) {
      if (!m?.id) continue;
      batch.set(doc(this.db, 'users', uid, 'mistakes', m.id), {
        id: m.id,
        text: m.text,
        lang: m.lang,
        sourceList: m.sourceList || '',
        wrongCount: m.wrongCount || 1,
        mastered: Boolean(m.mastered),
        note: m.note || '',
        lastWrongAt: m.lastWrongAt || Date.now(),
      });
    }

    if (prefs) {
      batch.set(
        doc(this.db, 'users', uid, 'prefs', 'settings'),
        {
          uiLang: prefs.uiLang || 'zh-HK',
          mode: prefs.mode || 'paper',
          lang: prefs.lang || 'zh-HK',
          speakPunctuation: Boolean(prefs.speakPunctuation),
          rate: Number(prefs.rate) || 0.85,
          repeatCount: Number(prefs.repeatCount) || 2,
          pauseSeconds: Number(prefs.pauseSeconds) || 7,
          shuffle: Boolean(prefs.shuffle),
          strictPunctuation: Boolean(prefs.strictPunctuation),
          caseSensitive: Boolean(prefs.caseSensitive),
          updatedAt: Date.now(),
        },
        { merge: true }
      );
    }

    await batch.commit();
    this.emitStatus('synced');
  }
}
