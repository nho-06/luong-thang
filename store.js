
import { firebaseConfig } from "./config.js";

function checkPath(group, id) {
  if (
    !["jobs", "shifts", "plans", "studies"].includes(group) ||
    typeof id !== "string" ||
    !id ||
    /[.#$\[\]\/\u0000-\u001F\u007F]/.test(id)
  ) {
    throw new Error("Đường dẫn dữ liệu không hợp lệ.");
  }
}

export async function openStore(
  onData,
  onStatus,
  onAuthReady
) {
  if (
    !firebaseConfig.apiKey ||
    !firebaseConfig.databaseURL
  ) {
    throw new Error(
      "config.js cần có apiKey và databaseURL."
    );
  }

  onStatus("wait", "Đang kết nối Firebase…");

  let appSDK;
  let authSDK;
  let dbSDK;

  try {
    [appSDK, authSDK, dbSDK] = await Promise.all([
      import(
        "https://www.gstatic.com/firebasejs/13.1.0/firebase-app.js"
      ),
      import(
        "https://www.gstatic.com/firebasejs/13.1.0/firebase-auth.js"
      ),
      import(
        "https://www.gstatic.com/firebasejs/13.1.0/firebase-database.js"
      )
    ]);
  } catch (error) {
    console.error("Lỗi tải Firebase SDK", error);

    throw new Error(
      "Không tải được Firebase SDK."
    );
  }

  const {
    initializeApp,
    getApps,
    getApp
  } = appSDK;

  const {
    getAuth,
    setPersistence,
    browserLocalPersistence,
    signInWithPopup,
    GoogleAuthProvider,
    onAuthStateChanged
  } = authSDK;

  const {
    getDatabase,
    ref,
    onValue,
    set,
    push,
    update
  } = dbSDK;

  const app = getApps().some(
    app => app.name === "[DEFAULT]"
  )
    ? getApp()
    : initializeApp(firebaseConfig);

  if (
    app.options.projectId !== firebaseConfig.projectId ||
    app.options.apiKey !== firebaseConfig.apiKey
  ) {
    throw new Error(
      "Ứng dụng đang dùng cấu hình Firebase khác config.js."
    );
  }

  const auth = getAuth(app);

  await setPersistence(
    auth,
    browserLocalPersistence
  );

  await auth.authStateReady();

  const user = auth.currentUser;

  let stopData;
  let stopConnection;

  onAuthStateChanged(auth, currentUser => {
    if (currentUser?.uid !== user?.uid) {
      stopData?.();
      stopConnection?.();

      onData({
        jobs: {},
        shifts: {},
        plans: {},
        studies: {}
      });

      location.reload();
    }
  });

  // Đăng nhập hoặc chuyển tài khoản Google
  onAuthReady(
    async () => {
      const provider = new GoogleAuthProvider();

      provider.setCustomParameters({
        prompt: "select_account"
      });

      await signInWithPopup(auth, provider);

      location.reload();
    },
    user?.email
  );

  if (!user) {
    onStatus(
      "wait",
      "Đăng nhập Google để mở sổ"
    );

    return null;
  }

  const db = getDatabase(
    app,
    firebaseConfig.databaseURL
  );

  // Mỗi tài khoản có đường dẫn dữ liệu riêng
  const userPath = `users/${user.uid}`;
  const userRef = ref(db, userPath);

  let loaded = false;
  let failed = false;
  let connected = false;

  function showStatus() {
    if (failed) {
      onStatus(
        "error",
        "Chưa mở được sổ"
      );
    } else if (!connected) {
      onStatus(
        "wait",
        "Đang chờ kết nối…"
      );
    } else if (!loaded) {
      onStatus(
        "wait",
        "Đang tải dữ liệu cá nhân…"
      );
    } else {
      onStatus(
        "cloud",
        "Firebase · đã kết nối"
      );
    }
  }

  stopConnection = onValue(
    ref(db, ".info/connected"),
    snapshot => {
      connected = snapshot.val() === true;
      showStatus();
    }
  );

  try {
    await new Promise((resolve, reject) => {
      stopData = onValue(
        userRef,
        snapshot => {
          if (auth.currentUser?.uid !== user.uid) {
            return;
          }

          // Tài khoản mới chưa có dữ liệu
          // sẽ được sử dụng sổ trống.
          const value = snapshot.val() || {};

          onData({
            jobs: value.jobs || {},
            shifts: value.shifts || {},
            plans: value.plans || {},
            studies: value.studies || {}
          });

          loaded = true;
          failed = false;

          showStatus();
          resolve();
        },

        error => {
          failed = true;
          showStatus();

          console.error(
            "Lỗi đọc dữ liệu cá nhân",
            error
          );

          reject(
            new Error(
              `Firebase từ chối đọc dữ liệu (${
                error.code || error.message
              }). Kiểm tra Database Rules.`
            )
          );
        }
      );
    });
  } catch (error) {
    stopConnection?.();
    stopData?.();

    throw error;
  }

  function checkSession() {
    if (auth.currentUser?.uid !== user.uid) {
      throw new Error(
        "Tài khoản đã thay đổi. Hãy tải lại trang."
      );
    }

    if (failed || !loaded) {
      throw new Error(
        "Chưa có quyền truy cập dữ liệu."
      );
    }
  }

  return {
    id: () => {
      checkSession();
      return push(userRef).key;
    },

    async putMany(group, rows) {
      checkSession();

      const updates = {};

      for (const [id, value] of Object.entries(rows)) {
        checkPath(group, id);

        updates[group + "/" + id] = value;
      }

      await update(userRef, updates);
    },

    async put(group, id, value) {
      checkSession();

      checkPath(group, id);

      await set(
        ref(db, `${userPath}/${group}/${id}`),
        value
      );
    }
  };
}
