# Firebase Parent Login & Real-Time Web ↔ PWA Cloud Sync Setup Guide

This 3-minute setup enables **Google Sign-In**, **Email/Password accounts**, and **automatic real-time sync** between the Web version and installed iOS/Android PWAs for every parent you share Dictation Buddy with.

> **Storage Note:** Word lists are stored in **Cloud Firestore** inside your free Firebase project (NOT in your personal Google Drive). Each parent can only read/edit their own private word lists (`users/{uid}/lists`), while you (as the Firebase project owner) can view and back up all collections in Firebase Console.

---

## Step 1: Create a Free Firebase Project
1. Open [Firebase Console](https://console.firebase.google.com/) and click **Create a project** (e.g. `dictation-buddy`).
2. You may disable Google Analytics (not required) and click **Create project**.

## Step 2: Enable Authentication (Google + Email/Password)
1. In the left menu, go to **Build → Authentication → Get started**.
2. Under **Sign-in method**, enable:
   - **Email/Password**
   - **Google** (select your support email and Save)
3. Go to **Authentication → Settings → Authorized domains** and add:
   - `domleungok.github.io` (and keep `localhost` for local testing).

## Step 3: Create Cloud Firestore Database & Apply Security Rules
1. In the left menu, go to **Build → Firestore Database → Create database**.
2. Choose a nearby region (e.g. `asia-east2` Hong Kong) and start in **Production mode**.
3. Open the **Rules** tab, paste the contents of [`firestore.rules`](./firestore.rules), and click **Publish**:

```javascript
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /users/{userId} {
      allow read, write: if request.auth != null && request.auth.uid == userId;
      match /lists/{listId} {
        allow read, write: if request.auth != null && request.auth.uid == userId;
      }
      match /mistakes/{mistakeId} {
        allow read, write: if request.auth != null && request.auth.uid == userId;
      }
      match /prefs/{docId} {
        allow read, write: if request.auth != null && request.auth.uid == userId;
      }
    }
  }
}
```

## Step 4: Copy Your Web App Config into `js/firebase-config.js`
1. In Firebase Console, go to **Project settings (gear icon) → General → Your apps → Add app → Web (`</>`)**.
2. Register the app (e.g. `dictation-buddy-web`) and copy the `firebaseConfig` object.
3. Paste those values into `DEFAULT_FIREBASE_CONFIG` inside [`js/firebase-config.js`](./js/firebase-config.js) and push to `main`:

```js
export const DEFAULT_FIREBASE_CONFIG = {
  apiKey: 'AIza...',
  authDomain: 'your-project.firebaseapp.com',
  projectId: 'your-project',
  storageBucket: 'your-project.firebasestorage.app',
  messagingSenderId: '123456789',
  appId: '1:123456789:web:abcdef',
};
```

Once pushed, every parent opening `https://domleungok.github.io/dictation-buddy/` (both Web and installed PWA) can immediately sign in and sync their private 題庫 in real time!

> **Quick Test Tip:** You can also test your `firebaseConfig` immediately without committing by clicking **Sign In / Sync → Configure / Paste Firebase Config** inside the live app.
