import { getEmbeddedServiceAccount, getEmbeddedDatabaseUrl } from './firebase-credentials.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import admin from 'firebase-admin';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getDatabase } from 'firebase-admin/database';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

class FirebaseManager {
  constructor() {
    this.isInitialized = false;
    this.firestore = null;
    this.rtdb = null;
    this.projectId = null;
    this.databaseURL = null;
    this.app = null;
    this.init();
  }

  init(customConfig = null) {
    const existingApps = admin.getApps ? admin.getApps() : [];
    if (existingApps.length > 0) {
      this.app = existingApps[0];
      try { this.firestore = getFirestore(this.app); } catch (e) {}
      try { this.rtdb = getDatabase(this.app); } catch (e) {}
      this.isInitialized = true;
      return;
    }

    let serviceAccount = null;
    let databaseURL = process.env.FIREBASE_DATABASE_URL || getEmbeddedDatabaseUrl() || 'https://database-alight-motion-default-rtdb.firebaseio.com/';

    // 0. Auto-load from embedded credentials file (Zero Config!)
    try {
      const embedded = getEmbeddedServiceAccount();
      if (embedded && embedded.project_id) {
        serviceAccount = embedded;
        console.log('🔥 [Firebase] Terhubung otomatis via file kredensial lokal (Zero Config Railway)!');
      }
    } catch (e) {}

    if (customConfig && customConfig.serviceAccount) {
      serviceAccount = customConfig.serviceAccount;
      if (customConfig.databaseURL) databaseURL = customConfig.databaseURL;
    }

    // 1. Check local file candidates
    if (!serviceAccount) {
      const candidateFiles = [
        path.join(ROOT_DIR, 'serviceAccountKey.json'),
        path.join(ROOT_DIR, 'firebase-service-account.json'),
        path.join(ROOT_DIR, 'firebase-key.json'),
        path.join(ROOT_DIR, 'gopay', 'serviceAccountKey.json'),
        path.join(ROOT_DIR, 'data', 'serviceAccountKey.json'),
        path.join(process.cwd(), 'serviceAccountKey.json'),
        path.join('/data', 'serviceAccountKey.json')
      ];

      for (const filePath of candidateFiles) {
        if (fs.existsSync(filePath)) {
          try {
            const raw = fs.readFileSync(filePath, 'utf8');
            serviceAccount = JSON.parse(raw);
            console.log(`🔥 [Firebase] Loading Service Account from: ${filePath}`);
            break;
          } catch (e) {
            console.warn(`⚠️ [Firebase] Failed to parse key file ${filePath}:`, e.message);
          }
        }
      }
    }

    // 2. Check environment variable FIREBASE_SERVICE_ACCOUNT (JSON string or base64)
    if (!serviceAccount && process.env.FIREBASE_SERVICE_ACCOUNT) {
      try {
        const val = process.env.FIREBASE_SERVICE_ACCOUNT.trim();
        if (val.startsWith('{')) {
          serviceAccount = JSON.parse(val);
        } else {
          const decoded = Buffer.from(val, 'base64').toString('utf8');
          serviceAccount = JSON.parse(decoded);
        }
        console.log('🔥 [Firebase] Loading Service Account from FIREBASE_SERVICE_ACCOUNT env var');
      } catch (e) {
        console.warn('⚠️ [Firebase] Failed to parse FIREBASE_SERVICE_ACCOUNT env var:', e.message);
      }
    }

    // 3. Check individual environment variables
    if (!serviceAccount && process.env.FIREBASE_PROJECT_ID && process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY) {
      serviceAccount = {
        project_id: process.env.FIREBASE_PROJECT_ID,
        client_email: process.env.FIREBASE_CLIENT_EMAIL,
        private_key: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n')
      };
      console.log('🔥 [Firebase] Loading Service Account from individual FIREBASE_* env variables');
    }

    if (!serviceAccount) {
      console.log('ℹ️ [Firebase] Belum ada kredensial FIREBASE_SERVICE_ACCOUNT. Menggunakan database lokal.');
      this.isInitialized = false;
      return;
    }

    try {
      this.projectId = serviceAccount.project_id || 'unknown';
      this.databaseURL = databaseURL || (this.projectId ? `https://${this.projectId}-default-rtdb.firebaseio.com/` : null);

      const credential = admin.cert ? admin.cert(serviceAccount) : admin.credential.cert(serviceAccount);
      const appConfig = {
        credential
      };
      if (this.databaseURL) {
        appConfig.databaseURL = this.databaseURL;
      }

      this.app = admin.initializeApp(appConfig);

      try {
        this.firestore = getFirestore(this.app);
      } catch (e) {
        console.warn('⚠️ [Firebase] Firestore initialization warning:', e.message);
      }

      try {
        if (this.databaseURL) {
          this.rtdb = getDatabase(this.app);
        }
      } catch (e) {}

      this.isInitialized = true;
      console.log(`✅ [Firebase] Terhubung ke Cloud Firebase! Project: ${this.projectId}`);
    } catch (err) {
      console.error('❌ [Firebase] Inisialisasi Firebase gagal:', err.message);
      this.isInitialized = false;
    }
  }

  isReady() {
    return this.isInitialized && (this.firestore !== null || this.rtdb !== null);
  }

  /* ==========================================================================
     GENERIC DOCUMENT STORAGE (APP STORAGE)
     ========================================================================== */
  async saveJSON(name, data) {
    if (!this.isReady()) return false;
    let saved = false;

    if (this.rtdb) {
      try {
        await this.rtdb.ref(`app_storage/${name}`).set({
          data,
          updatedAt: Date.now()
        });
        saved = true;
      } catch (e) {
        console.warn(`⚠️ [Firebase] Realtime Database save ${name} error:`, e.message);
      }
    }

    if (this.firestore) {
      try {
        const docRef = this.firestore.collection('app_storage').doc(name);
        await docRef.set({
          data,
          updatedAt: FieldValue.serverTimestamp()
        }, { merge: true });
        saved = true;
      } catch (e) {}
    }

    return saved;
  }

  async loadJSON(name) {
    if (!this.isReady()) return null;

    if (this.rtdb) {
      try {
        const snap = await this.rtdb.ref(`app_storage/${name}`).once('value');
        if (snap.exists()) {
          const val = snap.val();
          if (val && val.data !== undefined) {
            return val.data;
          }
        }
      } catch (e) {}
    }

    if (this.firestore) {
      try {
        const docRef = this.firestore.collection('app_storage').doc(name);
        const snap = await docRef.get();
        if (snap.exists) {
          const doc = snap.data();
          if (doc && doc.data !== undefined) {
            return doc.data;
          }
        }
      } catch (e) {}
    }

    return null;
  }
}

const firebaseManager = new FirebaseManager();
export default firebaseManager;
