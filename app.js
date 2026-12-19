import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps, deleteApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut,
  setPersistence, browserLocalPersistence, createUserWithEmailAndPassword, updateProfile
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  getFirestore, collection, doc, getDoc, getDocs, setDoc, updateDoc,
  query, where, orderBy, limit, writeBatch, runTransaction, serverTimestamp
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";

// --------------------------- Firebase setup ---------------------------
const APP_NAME = "victory-academy-crm";
const existing = getApps().find(a => a.name === APP_NAME);
const app = existing || initializeApp(firebaseConfig, APP_NAME);
const auth = getAuth(app);
const db = getFirestore(app);

// --------------------------- DOM and state ---------------------------
const $ = (id) => document.getElementById(id);
const loginScreen = $("loginScreen");
const appShell = $("appShell");
const viewRoot = $("viewRoot");
const loginError = $("loginError");
const dialog = $("appDialog");
const dialogForm = $("dialogForm");
const dialogBody = $("dialogBody");
const dialogSubmit = $("dialogSubmit");
let currentUser = null;
let currentProfile = null;
let activeView = "dashboard";
let attendanceStudents = [];
let attendanceLatest = new Map();
let attendanceContext = { date: "", batch: "Morning", category: "Beginner" };
let toastTimer = null;

const ROLE_LABELS = { owner: "Owner", coach: "Coach", reception: "Reception" };
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DAY_OPTIONS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const studentAccessKey = (batch, category) => `${batch}|${category}`;
const assignmentKey = (day, batch, category) => `${day}|${batch}|${category}`;
const dayForISO = (iso) => WEEKDAYS[new Date(`${iso}T00:00:00`).getDay()];
const coachAssignments = () => Array.isArray(currentProfile?.classAssignmentKeys) ? currentProfile.classAssignmentKeys : [];
const coachStudentKeys = () => Array.isArray(currentProfile?.studentAccessKeys) ? currentProfile.studentAccessKeys : [...new Set(coachAssignments().map(k => k.split("|").slice(1).join("|")))];
const coachCanAccessClass = (date, batch, category) => isOwner() || (isCoach() && coachAssignments().includes(assignmentKey(dayForISO(date), batch, category)));
const VIEW_TITLES = {
  dashboard: "Dashboard", students: "Students", attendance: "Attendance",
  payments: "Money", courts: "Court bookings", memberships: "Memberships", occupancy: "Court occupancy", exams: "Examinations",
  notifications: "Notifications", staff: "Staff & access", activity: "Activity log"
};
const isOwner = () => currentProfile?.role === "owner";
const isCoach = () => currentProfile?.role === "coach";
const isReception = () => currentProfile?.role === "reception";
const canOperateMoney = () => isOwner() || isReception();
const canOperateCourts = () => isOwner() || isReception();
const canManageStudents = () => isOwner() || isReception();
const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
};
const monthStartISO = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-01`;
const money = (n) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(Number(n || 0));
const prettyDate = (iso) => iso ? new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—";
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
const ICO = (b) => `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${b}</svg>`;
const NOTE_ICONS = {
  fee: ICO('<path d="M6 3h12"/><path d="M6 8h12"/><path d="m6 13 8.5 8"/><path d="M6 13h3"/><path d="M9 13c6.667 0 6.667-10 0-10"/>'),
  attendance: ICO('<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/><path d="m9 16 2 2 4-4"/>'),
  staff: ICO('<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>'),
  court: ICO('<rect width="18" height="14" x="3" y="5" rx="1"/><path d="M12 5v14"/><path d="M3 12h18"/>')
};
const initials = (name = "V") => name.trim().split(/\s+/).slice(0,2).map(x => x[0] || "").join("").toUpperCase();
const actor = () => ({
  createdByUid: currentUser.uid,
  createdByName: currentProfile.name,
  createdByEmail: currentProfile.email
});
const auditActor = () => ({
  actorUid: currentUser.uid,
  actorName: currentProfile.name,
  actorEmail: currentProfile.email
});
function toast(message, error = false) {
  const el = $("toast");
  el.textContent = message;
  el.className = `toast show${error ? " error" : ""}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.className = "toast", 3200);
}
function showError(error, prefix = "Something went wrong") {
  console.error(prefix, error);
  toast(`${prefix}: ${error?.message || error}`, true);
}
function addAuditToBatch(batch, action, targetType, targetId, details = {}) {
  const ref = doc(collection(db, "auditLogs"));
  batch.set(ref, {
    action, targetType, targetId, details,
    ...auditActor(), createdAt: serverTimestamp()
  });
}
function addAuditToTransaction(tx, action, targetType, targetId, details = {}) {
  const ref = doc(collection(db, "auditLogs"));
  tx.set(ref, {
    action, targetType, targetId, details,
    ...auditActor(), createdAt: serverTimestamp()
  });
}
function canOpenView(view) {
  if (["payments", "courts", "memberships"].includes(view)) return canOperateMoney();
  if (view === "occupancy") return isOwner();
  if (["attendance", "exams"].includes(view)) return isOwner() || isCoach();
  if (["staff", "activity"].includes(view)) return isOwner();
  return ["dashboard", "students", "notifications"].includes(view);
}

// --------------------------- Dialog helpers ---------------------------
function openDialog(title, bodyHTML, submitLabel, onSubmit) {
  $("dialogTitle").textContent = title;
  dialogBody.innerHTML = bodyHTML;
  dialogSubmit.textContent = submitLabel || "Save";
  dialogSubmit.classList.remove("danger-action");
  $("dialogCancel").textContent = "Cancel";
  dialog.showModal();
  dialogForm.onsubmit = async (event) => {
    event.preventDefault();
    dialogSubmit.disabled = true;
    try {
      await onSubmit(new FormData(dialogForm));
      dialog.close();
    } catch (error) {
      showError(error, "Could not save");
    } finally {
      dialogSubmit.disabled = false;
    }
  };
}
$("dialogClose").addEventListener("click", () => dialog.close());
$("dialogCancel").addEventListener("click", () => dialog.close());
dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });

// --------------------------- Authentication ---------------------------
function showLoginPanel() {
  $("loginPanel").classList.remove("hidden");
  $("signupPanel").classList.add("hidden");
  loginError.textContent = "";
  $("signupError").textContent = "";
}

$("showSignupBtn").addEventListener("click", () => {
  $("loginPanel").classList.add("hidden");
  $("signupPanel").classList.remove("hidden");
  loginError.textContent = "";
  $("signupError").textContent = "";
});
$("showLoginBtn").addEventListener("click", showLoginPanel);

$("loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  loginError.textContent = "";
  const email = $("loginEmail").value.trim();
  const password = $("loginPassword").value;
  const button = event.currentTarget.querySelector("button[type=submit]");
  button.disabled = true;
  button.textContent = "Signing in…";
  try {
    await setPersistence(auth, browserLocalPersistence);
    await signInWithEmailAndPassword(auth, email, password);
  } catch (error) {
    loginError.textContent = authErrorMessage(error);
  } finally {
    button.disabled = false;
    button.textContent = "Sign in";
  }
});

function authErrorMessage(error) {
  const messages = {
    "auth/invalid-credential": "Email or password is incorrect.",
    "auth/user-not-found": "No account exists for this email address.",
    "auth/wrong-password": "Email or password is incorrect.",
    "auth/email-already-in-use": "An account already exists with this email. Try signing in.",
    "auth/weak-password": "Choose a stronger password with at least 8 characters.",
    "auth/invalid-email": "Enter a valid email address.",
    "auth/operation-not-allowed": "Email/password sign-in is not enabled in Firebase Authentication.",
    "auth/network-request-failed": "Network error. Check your connection and try again."
  };
  return messages[error?.code] || error?.message || "Authentication failed. Please try again.";
}

$("signupForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const errorBox = $("signupError");
  errorBox.textContent = "";
  const name = $("signupName").value.trim();
  const email = $("signupEmail").value.trim().toLowerCase();
  const password = $("signupPassword").value;
  const confirmPassword = $("signupPasswordConfirm").value;
  const button = $("signupSubmitBtn");

  if (!name || name.length > 80) {
    errorBox.textContent = "Enter your name (up to 80 characters).";
    return;
  }
  if (password.length < 8) {
    errorBox.textContent = "Password must be at least 8 characters.";
    return;
  }
  if (password !== confirmPassword) {
    errorBox.textContent = "The passwords do not match.";
    return;
  }

  button.disabled = true;
  button.textContent = "Creating your account…";
  let secondaryApp = null;
  let authAccountCreated = false;
  try {
    // Use a secondary Auth instance so creating an account never replaces
    // an already signed-in owner/session in the main CRM Auth instance.
    secondaryApp = initializeApp(firebaseConfig, `public-signup-${Date.now()}`);
    const secondaryAuth = getAuth(secondaryApp);
    const secondaryDb = getFirestore(secondaryApp);
    await setPersistence(secondaryAuth, browserLocalPersistence);
    const credential = await createUserWithEmailAndPassword(secondaryAuth, email, password);
    authAccountCreated = true;
    await updateProfile(credential.user, { displayName: name });

    // A new account may create only its own pending profile. Firestore rules
    // must enforce role=pending and active=false for this self-registration.
    await setDoc(doc(secondaryDb, "users", credential.user.uid), {
      name,
      email,
      role: "pending",
      active: false,
      status: "pending",
      createdAt: serverTimestamp()
    });

    await signOut(secondaryAuth);
    await signInWithEmailAndPassword(auth, email, password);
    toast("Account created. Your access request is awaiting approval.");
  } catch (error) {
    console.error("Signup failed", error);
    if (authAccountCreated) {
      errorBox.textContent = `Your authentication account was created, but the access request could not be saved: ${authErrorMessage(error)}. Contact the academy owner before trying to sign up again.`;
      // Keep the newly-created account out of the CRM if profile creation failed.
      await signOut(secondaryApp ? getAuth(secondaryApp) : auth).catch(() => {});
    } else {
      errorBox.textContent = authErrorMessage(error);
    }
  } finally {
    if (secondaryApp) await deleteApp(secondaryApp).catch(() => {});
    button.disabled = false;
    button.textContent = "Create account & request access";
  }
});

async function signOutAndReturnToLogin() {
  await signOut(auth);
  currentUser = null;
  currentProfile = null;
  $("pendingScreen").classList.add("hidden");
  loginScreen.classList.remove("hidden");
  appShell.classList.add("hidden");
  showLoginPanel();
}

$("logoutBtn").addEventListener("click", async () => {
  await signOutAndReturnToLogin();
  toast("Signed out.");
});
$("pendingLogoutBtn").addEventListener("click", async () => {
  await signOutAndReturnToLogin();
});
$("checkApprovalBtn").addEventListener("click", async () => {
  const button = $("checkApprovalBtn");
  if (!auth.currentUser) return signOutAndReturnToLogin();
  button.disabled = true;
  button.textContent = "Checking…";
  try {
    await handleAuthenticatedUser(auth.currentUser);
  } catch (error) {
    showError(error, "Could not check approval status");
  } finally {
    button.disabled = false;
    button.textContent = "Check approval status";
  }
});

async function handleAuthenticatedUser(user) {
  currentUser = user;
  appShell.classList.add("hidden");
  loginScreen.classList.add("hidden");

  const profileSnap = await getDoc(doc(db, "users", user.uid));
  if (!profileSnap.exists()) {
    currentProfile = null;
    $("pendingAccountEmail").textContent = user.email || "Your account";
    $("pendingScreen").classList.remove("hidden");
    return;
  }

  currentProfile = profileSnap.data();
  const approved = currentProfile.active === true
    && ["owner", "coach", "reception"].includes(currentProfile.role);

  if (!approved) {
    $("pendingAccountEmail").textContent = user.email || currentProfile.email || "Your account";
    $("pendingScreen").classList.remove("hidden");
    return;
  }

  $("pendingScreen").classList.add("hidden");
  loginScreen.classList.add("hidden");
  appShell.classList.remove("hidden");
  $("userName").textContent = currentProfile.name || user.email || "Staff member";
  $("userRole").textContent = ROLE_LABELS[currentProfile.role];
  $("userInitials").textContent = initials(currentProfile.name || user.email || "V");
  document.querySelectorAll(".owner-only").forEach(el => el.classList.toggle("hidden", !isOwner()));
  document.querySelectorAll('[data-view="payments"], [data-view="courts"], [data-view="memberships"]').forEach(el => el.classList.toggle("hidden", !canOperateMoney()));
  document.querySelectorAll('[data-view="attendance"], [data-view="exams"]').forEach(el => el.classList.toggle("hidden", !(isOwner() || isCoach())));
  document.querySelectorAll('[data-view="occupancy"]').forEach(el => el.classList.toggle("hidden", !isOwner()));
  await navigate("dashboard");
}

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    currentUser = null;
    currentProfile = null;
    appShell.classList.add("hidden");
    $("pendingScreen").classList.add("hidden");
    loginScreen.classList.remove("hidden");
    showLoginPanel();
    return;
  }
  try {
    await handleAuthenticatedUser(user);
  } catch (error) {
    showError(error, "Could not load staff profile");
    // A profile-read failure never grants access. Keep the session locked
    // so the user can sign out or try again after permissions are fixed.
    currentProfile = null;
    appShell.classList.add("hidden");
    loginScreen.classList.add("hidden");
    $("pendingAccountEmail").textContent = user.email || "Your account";
    $("pendingScreen").classList.remove("hidden");
  }
});

// --------------------------- Navigation ---------------------------
document.querySelectorAll("#mainNav [data-view]").forEach(button => {
  button.addEventListener("click", () => navigate(button.dataset.view));
});
async function navigate(view) {
  if (!canOpenView(view)) return toast("Your account does not have access to this section.", true);
  activeView = view;
  document.querySelectorAll("#mainNav [data-view]").forEach(button => button.classList.toggle("active", button.dataset.view === view));
  $("pageTitle").textContent = VIEW_TITLES[view] || "Dashboard";
  $("topDate").textContent = new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  viewRoot.innerHTML = '<div class="loading">Loading workspace…</div>';
  try {
    if (view === "dashboard") await renderDashboard();
    else if (view === "students") await renderStudents();
    else if (view === "attendance") await renderAttendance();
    else if (view === "payments") await renderPayments();
    else if (view === "courts") await renderCourts();
    else if (view === "memberships") await renderMemberships();
    else if (view === "occupancy") await renderOccupancy();
    else if (view === "exams") await renderExams();
    else if (view === "notifications") await renderNotifications();
    else if (view === "staff") await renderStaff();
    else if (view === "activity") await renderActivity();
  } catch (error) {
    viewRoot.innerHTML = `<div class="panel"><div class="empty-state">Could not load this section.<br><small>${esc(error.message)}</small></div></div>`;
    showError(error, "Load failed");
  }
}

// --------------------------- Dashboard ---------------------------
async function renderDashboard() {
  const today = todayISO();
  const attendancePromise = isOwner()
    ? getDocs(query(collection(db, "attendanceEntries"), where("date", "==", today)))
    : isCoach() && coachAssignments().length
      ? Promise.all(coachAssignments().map(key => getDocs(query(collection(db, "attendanceEntries"), where("date", "==", today), where("classKey", "==", key))))).then(snaps => ({ docs: snaps.flatMap(x => x.docs) }))
      : Promise.resolve({ docs: [] });
  const [students, attendanceSnap, slotsSnap, paymentsSnap] = await Promise.all([
    getStudents(), attendancePromise,
    canOperateCourts() ? getDocs(query(collection(db, "courtSlots"), where("date", "==", today))) : Promise.resolve({ docs: [] }),
    canOperateMoney() ? getDocs(query(collection(db, "payments"), where("date", ">=", monthStartISO()), where("date", "<=", today))) : Promise.resolve({ docs: [] })
  ]);
  const visibleStudents = isCoach() ? students.filter(s => coachCanAccessClass(today, s.batch, s.category)) : students;
  const activeStudents = visibleStudents.filter(s => s.status === "Active");
  const latestAttendance = new Map();
  attendanceSnap.docs.forEach(s => {
    const d = s.data(); const old = latestAttendance.get(d.studentId);
    const tm = d.createdAt?.toMillis?.() || 0;
    if (!old || tm >= old.tm) latestAttendance.set(d.studentId, { ...d, tm });
  });
  const present = [...latestAttendance.values()].filter(x => x.status === "Present").length;
  const absent = [...latestAttendance.values()].filter(x => x.status === "Absent").length;
  const leave = [...latestAttendance.values()].filter(x => x.status === "Leave").length;
  const pending = Math.max(0, activeStudents.length - latestAttendance.size);
  const slots = slotsSnap.docs.map(s => s.data());
  const todayDay = canOperateCourts() ? await loadDayReservations(today) : null;
  const bookedSlots = todayDay ? COURTS.reduce((sum, c) => sum + courtCounts(todayDay, c).used, 0) : 0;
  const totalSlots = COURTS.length * BOOKING_HOURS.length;
  const monthPayments = paymentsSnap.docs.map(s => s.data());
  const monthTotal = monthPayments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
  const feeSummary = canOperateMoney() ? await getFeeSummary(activeStudents) : null;
  const occupancy = Math.round(bookedSlots / totalSlots * 100);
  let activityHtml = "";
  if (isOwner()) {
    const logSnap = await getDocs(query(collection(db, "auditLogs"), orderBy("createdAt", "desc"), limit(5)));
    activityHtml = `<div class="panel"><div class="panel-head"><h3>Recent activity</h3><button class="btn btn-quiet btn-small" data-go="activity">View all</button></div><div class="panel-body">${logSnap.empty ? '<div class="empty-state">No recorded activity yet.</div>' : logSnap.docs.map(s => { const d=s.data(); return `<div class="activity-line"><div class="activity-dot"></div><div><strong>${esc(d.action || "Activity")} · ${esc(d.targetType || "record")}</strong><small>${esc(d.actorName || "Staff")} · ${esc(d.actorEmail || "")} · ${d.createdAt?.toDate ? d.createdAt.toDate().toLocaleString("en-IN") : "Just now"}</small></div></div>`; }).join("")}</div></div>`;
  }
  const ownerExtra = isOwner() ? `
    <div class="metric-grid metric-grid-3">
      <div class="metric"><div class="metric-label">Fees overdue</div><div class="metric-value">${feeSummary.overdue}</div><div class="metric-foot">Students requiring follow-up</div></div>
      <div class="metric"><div class="metric-label">Due in next 3 days</div><div class="metric-value">${feeSummary.upcoming + feeSummary.today}</div><div class="metric-foot">Upcoming and due today</div></div>
      <div class="metric"><div class="metric-label">Court occupancy</div><div class="metric-value">${occupancy}%</div><div class="metric-foot">${bookedSlots} of ${totalSlots} court-hours booked today</div></div>
    </div>
    <div class="split">
      <div class="panel"><div class="panel-head"><h3>Today's attendance</h3><button class="btn btn-quiet btn-small" data-go="attendance">Open attendance</button></div><div class="panel-body"><div class="stat-row"><span>Present</span><strong>${present}</strong></div><div class="stat-bar"><span class="stat-present" style="width:${activeStudents.length ? present/activeStudents.length*100 : 0}%"></span></div><div class="stat-row"><span>Absent</span><strong>${absent}</strong></div><div class="stat-bar"><span class="stat-absent" style="width:${activeStudents.length ? absent/activeStudents.length*100 : 0}%"></span></div><div class="stat-row"><span>Leave</span><strong>${leave}</strong></div><div class="stat-row"><span>Pending</span><strong>${pending}</strong></div><p class="section-note">Attendance rate excludes leave and pending marks.</p></div></div>
      <div class="panel"><div class="panel-head"><h3>Fee health</h3><button class="btn btn-quiet btn-small" data-go="notifications">View alerts</button></div><div class="panel-body">
  <div class="fee-health">
    <div class="fee-health-number">${feeSummary.overdue}</div>
    <div>
      <strong>students overdue</strong>
      <p class="section-note">${feeSummary.partial} partial · ${feeSummary.upcoming} upcoming · ${feeSummary.paid} marked paid</p>
    </div>
  </div>
  <p class="section-note">
    Fee indicators are estimates based on current-month payment entries and each student's joining day, not a complete charge ledger.
  </p>
</div></div><p class="section-note">Fee indicators are estimates based on current-month payment entries and each student's joining day, not a complete charge ledger.</p></div>
    </div>` : `
    <div class="split"><div class="panel"><div class="panel-head"><h3>Today's attendance</h3><button class="btn btn-quiet btn-small" data-go="attendance">Open attendance</button></div><div class="panel-body"><div class="stat-row"><span>Present</span><strong>${present}</strong></div><div class="stat-row"><span>Absent</span><strong>${absent}</strong></div><div class="stat-row"><span>Leave</span><strong>${leave}</strong></div><div class="stat-row"><span>Pending</span><strong>${pending}</strong></div></div></div><div class="panel"><div class="panel-head"><h3>Quick actions</h3></div><div class="panel-body list-stack"><div class="list-item"><span><strong>Student directory</strong><br><small class="muted">Find a student profile</small></span><button class="btn btn-quiet btn-small" data-go="students">Open</button></div><div class="list-item"><span><strong>Examinations</strong><br><small class="muted">Record a test result</small></span><button class="btn btn-quiet btn-small" data-go="exams">Open</button></div></div></div></div>`;
  viewRoot.innerHTML = `
    <div class="page-intro"><div><h3>Academy overview</h3><p>${prettyDate(today)}</p></div><span class="pill green">${ROLE_LABELS[currentProfile.role]} workspace</span></div>
    <div class="metric-grid">
      <div class="metric"><div class="metric-label">Active students</div><div class="metric-value">${activeStudents.length}</div><div class="metric-foot">${visibleStudents.length-activeStudents.length} discontinued · total records ${visibleStudents.length}</div></div>
      <div class="metric"><div class="metric-label">Present today</div><div class="metric-value">${present}</div><div class="metric-foot">${absent} absent · ${leave} on leave · ${pending} pending</div></div>
      ${canOperateMoney() ? `<div class="metric"><div class="metric-label">Net collection this month</div><div class="metric-value">${money(monthTotal)}</div><div class="metric-foot">${monthPayments.length} ledger entries</div></div>` : `<div class="metric"><div class="metric-label">Your access</div><div class="metric-value">Coaching</div><div class="metric-foot">Student, attendance and exam tools</div></div>`}
      ${canOperateCourts() ? `<div class="metric"><div class="metric-label">OccUPIed court-hours</div><div class="metric-value">${bookedSlots}</div><div class="metric-foot">Across six courts today</div></div>` : `<div class="metric"><div class="metric-label">Attendance marked</div><div class="metric-value">${latestAttendance.size}</div><div class="metric-foot">Students with an entry today</div></div>`}
    </div>
    ${ownerExtra}
    <div class="panel"><div class="panel-head"><h3>Quick actions</h3><span class="section-note">Common tasks</span></div><div class="panel-body quick-action-grid">
      <button class="quick-action" data-go="students"><strong>Add / find student</strong><span>Student records and profiles</span></button>
      ${(isOwner()||isCoach())?'<button class="quick-action" data-go="attendance"><strong>Mark attendance</strong><span>Class-wise daily attendance</span></button>':''}
      ${(isOwner()||isCoach())?'<button class="quick-action" data-go="exams"><strong>Examinations</strong><span>Append test attempts and retests</span></button>':''}
      ${canOperateMoney()?'<button class="quick-action" data-go="payments"><strong>Record payment</strong><span>Collections and reversals</span></button>':''}
      ${canOperateCourts()?'<button class="quick-action" data-go="courts"><strong>Court booking</strong><span>Reception booking workspace</span></button><button class="quick-action" data-go="memberships"><strong>Memberships</strong><span>Recurring court reservations</span></button>':''}
      ${isOwner()?'<button class="quick-action" data-go="occupancy"><strong>Court occupancy</strong><span>Owner-only utilisation overview</span></button>':''}
    </div></div>
    ${activityHtml}
    <p class="section-note">Prototype note: fee indicators are estimates until monthly charges and allocations are implemented. Review business rules, security and backup/restore before production use.</p>`;
  viewRoot.querySelectorAll("[data-go]").forEach(b => b.addEventListener("click", () => navigate(b.dataset.go)));
}

// --------------------------- Students ---------------------------
async function getStudents() {
  let snapDocs = [];
  if (isCoach()) {
    const keys = coachStudentKeys();
    if (!keys.length) return [];
    const snapshots = await Promise.all(keys.map(key => {
      const [batch, category] = key.split("|");
      return getDocs(query(collection(db, "students"), where("classAccessKey", "==", key)));
    }));
    snapDocs = snapshots.flatMap(x => x.docs);
  } else {
    const snap = await getDocs(collection(db, "students"));
    snapDocs = snap.docs;
  }
  let students = snapDocs.map(s => ({ id: s.id, ...s.data() }));
  if (canOperateMoney()) {
    const financeSnap = await getDocs(collection(db, "studentFinancials"));
    const finance = new Map(financeSnap.docs.map(d => [d.id, d.data()]));
    students = students.map(st => ({ ...st, ...(finance.get(st.id) || {}) }));
  }
  return students.sort((a,b) => String(a.studentId || a.id).localeCompare(String(b.studentId || b.id)));
}
async function renderStudents() {
  const students = await getStudents();
  const addButton = canManageStudents() ? '<button id="addStudentBtn" class="btn btn-primary">+ Add student</button>' : '';
  viewRoot.innerHTML = `
    <div class="page-intro"><div><h3>Student directory</h3><p>Profiles, class assignment and fee health. Select a student to open their full record.</p></div><div class="toolbar">${addButton}<button id="exportStudentsBtn" class="btn btn-quiet">↓ Export CSV</button></div></div>
    <div class="panel"><div class="panel-head directory-head"><h3>All students <span class="pill">${students.length}</span></h3><div class="filter-row"><input class="search" id="studentSearch" placeholder="Search name, phone or ID"><select id="studentStatus" aria-label="Status"><option value="all">All statuses</option><option>Active</option><option>Discontinued</option></select><select id="studentClass" aria-label="Class"><option value="all">All classes</option><option value="Morning|Beginner">Morning · Beginner</option><option value="Morning|Intermediate">Morning · Intermediate</option><option value="Evening|Beginner">Evening · Beginner</option><option value="Evening|Intermediate">Evening · Intermediate</option></select><select id="studentSort" aria-label="Sort students"><option value="name">Name A–Z</option><option value="name-desc">Name Z–A</option><option value="newest">Recently added</option>${canOperateMoney()?'<option value="fee-high">Highest fee</option><option value="fee-low">Lowest fee</option>':''}</select></div></div><div class="table-wrap"><table><thead><tr><th>Student</th><th>ID</th><th>Class</th><th>Level</th>${canOperateMoney()?'<th>Monthly fee</th><th>Fee status</th>':''}<th>Status</th>${canManageStudents()?'<th></th>':''}</tr></thead><tbody id="studentRows"></tbody></table></div></div>
    ${canOperateMoney()?'<p class="section-note">Fee indicators are estimates based on current-month coaching payments and the joining-day anchor. They are not a substitute for an invoice/charge ledger.</p>':''}`;
  const body = $("studentRows");
  let payments = [];
  if (canOperateMoney()) {
    const paySnap = await getDocs(query(collection(db,"payments"), where("date", ">=", monthStartISO()), where("date", "<=", todayISO())));
    payments = paySnap.docs.map(d=>d.data());
  }
  const feeMap = new Map(students.map(st => [st.id, canOperateMoney() ? getFeeInfo(st,payments) : null]));
  function paint() {
    const term = $("studentSearch").value.trim().toLowerCase();
    const st = $("studentStatus").value;
    const klass = $("studentClass").value;
    const sort = $("studentSort").value;
    let filtered = students.filter(s => {
      const hay = `${s.name||""} ${s.phone||""} ${s.studentId||s.id}`.toLowerCase();
      return (!term || hay.includes(term)) && (st === "all" || s.status === st) && (klass === "all" || `${s.batch}|${s.category}` === klass);
    });
    filtered.sort((a,b) => {
      if (sort === "name-desc") return String(b.name).localeCompare(String(a.name));
      if (sort === "newest") return (b.createdAt?.toMillis?.()||0)-(a.createdAt?.toMillis?.()||0);
      if (sort === "fee-high") return Number(b.monthlyFee||0)-Number(a.monthlyFee||0);
      if (sort === "fee-low") return Number(a.monthlyFee||0)-Number(b.monthlyFee||0);
      return String(a.name).localeCompare(String(b.name));
    });
    body.innerHTML = filtered.length ? filtered.map(stu => {
      const fee = feeMap.get(stu.id);
      return `<tr class="clickable-row" data-open-student="${esc(stu.id)}"><td><div class="person"><div class="person-dot">${esc(initials(stu.name||"S"))}</div><div><strong>${esc(stu.name)}</strong><small>${esc(stu.phone || "No phone")}</small></div></div></td><td>${esc(stu.studentId || stu.id)}</td><td>${esc(stu.batch)} · ${esc(stu.category)}</td><td>${esc(stu.level || "—")}</td>${canOperateMoney()?`<td>${money(stu.monthlyFee)}</td><td>${fee ? feePill(fee.status) : '<span class="pill">Not configured</span>'}</td>`:''}<td><span class="pill ${stu.status === "Active" ? "green" : "red"}">${esc(stu.status)}</span></td>${canManageStudents()?`<td><button class="btn btn-quiet btn-small" data-status-id="${esc(stu.id)}" data-status="${esc(stu.status)}">${stu.status === "Active" ? "Discontinue" : "Reactivate"}</button></td>`:""}</tr>`;
    }).join("") : '<tr><td colspan="8" class="empty-state">No matching students.</td></tr>';
    body.querySelectorAll("[data-open-student]").forEach(row => row.addEventListener("click", (e) => { if (e.target.closest("button")) return; renderStudentProfile(row.dataset.openStudent); }));
    body.querySelectorAll("[data-status-id]").forEach(button => button.addEventListener("click", (e) => { e.stopPropagation(); changeStudentStatus(button.dataset.statusId, button.dataset.status); }));
  }
  ["studentSearch","studentStatus","studentClass","studentSort"].forEach(id => $(id).addEventListener("input", paint));
  paint();
  if (canManageStudents()) $("addStudentBtn").addEventListener("click", showAddStudentDialog);
  $("exportStudentsBtn").addEventListener("click", () => exportCSV("students.csv", students.map(st=>({studentId:st.studentId||st.id,name:st.name,phone:st.phone,batch:st.batch,category:st.category,level:st.level,monthlyFee:st.monthlyFee,feeStatus:canOperateMoney()?feeMap.get(st.id)?.status:"restricted",status:st.status,joiningDate:st.joiningDate}))));
}

async function renderStudentProfile(studentId) {
  const studentRef = doc(db,"students",studentId);
  const studentSnap = await getDoc(studentRef);
  if (!studentSnap.exists()) return toast("Student record not found.", true);
  const student = {id:studentSnap.id,...studentSnap.data()};
  let attDocs = [], examDocs = [];
  if (isOwner()) {
    const [attSnap, examSnap] = await Promise.all([
      getDocs(query(collection(db,"attendanceEntries"), where("studentId","==",studentId))),
      getDocs(query(collection(db,"examAttempts"), where("studentId","==",studentId)))
    ]);
    attDocs = attSnap.docs; examDocs = examSnap.docs;
  } else if (isCoach()) {
    const keys = coachAssignments();
    if (keys.length) {
      const [attSnaps, examSnaps] = await Promise.all([
        Promise.all(keys.map(key => getDocs(query(collection(db,"attendanceEntries"), where("studentId","==",studentId), where("classKey","==",key))))),
        Promise.all(keys.map(key => getDocs(query(collection(db,"examAttempts"), where("studentId","==",studentId), where("classKey","==",key)))))
      ]);
      attDocs = attSnaps.flatMap(x=>x.docs); examDocs = examSnaps.flatMap(x=>x.docs);
    }
  }
  const attSnap = { docs: attDocs }, examSnap = { docs: examDocs };
  const attendance = attSnap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>String(b.date).localeCompare(String(a.date)) || (b.createdAt?.toMillis?.()||0)-(a.createdAt?.toMillis?.()||0));
  const latestByDay = new Map();
  attendance.forEach(a=>{const old=latestByDay.get(a.date);const ts=a.createdAt?.toMillis?.()||0;if(!old||ts>old.ts)latestByDay.set(a.date,{...a,ts});});
  const finalMarks = [...latestByDay.values()];
  const present = finalMarks.filter(a=>a.status==="Present").length;
  const absent = finalMarks.filter(a=>a.status==="Absent").length;
  const leave = finalMarks.filter(a=>a.status==="Leave").length;
  const percentage = present+absent ? Math.round(present/(present+absent)*100) : 0;
  let feeHtml = "";
  if (canOperateMoney()) {
    const paymentSnap = await getDocs(query(collection(db,"payments"), where("studentCode","==",student.studentId||student.id)));
    const fee = getFeeInfo(student,paymentSnap.docs.map(d=>d.data()));
    feeHtml = `<div class="profile-stat"><span>Fee status</span>${feePill(fee.status)}<small>${money(fee.paid)} paid this month · ${money(fee.balance)} estimated balance</small></div>`;
  }
  const exams = examSnap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(b.createdAt?.toMillis?.()||0)-(a.createdAt?.toMillis?.()||0));
  const learningHistoryHtml = (isOwner() || isCoach()) ? `
    <div class="panel"><div class="panel-head"><h3>Attendance history</h3><span class="pill">${attendance.length} entries</span></div><div class="table-wrap"><table><thead><tr><th>Date</th><th>Class at the time</th><th>Mark</th><th>Recorded by</th><th>Note</th></tr></thead><tbody>${attendance.length?attendance.map(a=>`<tr><td>${prettyDate(a.date)}</td><td>${esc(a.batch)} · ${esc(a.category)}</td><td>${statusMark(a.status)}</td><td>${esc(a.createdByName||"Staff")}</td><td>${a.isCorrection?`Correction: ${esc(a.correction?.reason||"")}`:"—"}</td></tr>`).join(""):'<tr><td colspan="5" class="empty-state">No attendance history.</td></tr>'}</tbody></table></div></div>
    <div class="panel"><div class="panel-head"><h3>Examination progress</h3><button id="openStudentExams" class="btn btn-quiet btn-small">Open examinations</button></div><div class="table-wrap"><table><thead><tr><th>Date</th><th>Level</th><th>Test</th><th>Result</th><th>Retest</th></tr></thead><tbody>${exams.length?exams.map(e=>`<tr><td>${e.createdAt?.toDate?e.createdAt.toDate().toLocaleDateString("en-IN"):"—"}</td><td>${esc(e.level)}</td><td>${esc(e.testLabel||e.testNumber)}</td><td>${statusMark(e.result)}</td><td>${prettyDate(e.retestDate)}</td></tr>`).join(""):'<tr><td colspan="5" class="empty-state">No examination attempts recorded.</td></tr>'}</tbody></table></div></div>` : '<div class="permission-note">Attendance and examination history are restricted to coaching staff and owners.</div>';
  viewRoot.innerHTML = `<div class="page-intro"><div><button id="backStudentsBtn" class="text-button">← Back to students</button><h3>${esc(student.name)}</h3><p>${esc(student.studentId||student.id)} · ${esc(student.batch)} · ${esc(student.category)} · Level ${esc(student.level||"—")}</p></div><span class="pill ${student.status==="Active"?"green":"red"}">${esc(student.status)}</span></div>
    <div class="profile-grid"><div class="panel"><div class="panel-head"><h3>Student details</h3></div><div class="panel-body profile-details"><div><small>Phone</small><strong>${esc(student.phone||"—")}</strong></div><div><small>Joining date</small><strong>${prettyDate(student.joiningDate)}</strong></div><div><small>Class</small><strong>${esc(student.batch)} · ${esc(student.category)}</strong></div>${canOperateMoney()?`<div><small>Monthly fee</small><strong>${money(student.monthlyFee)}</strong></div>`:''}<div class="full-span"><small>Remarks</small><strong>${esc(student.remarks||"—")}</strong></div>${feeHtml}</div></div>
      ${(isOwner()||isCoach())?`<div class="panel"><div class="panel-head"><h3>Attendance summary</h3><button id="studentAttendanceExport" class="btn btn-quiet btn-small">Export CSV</button></div><div class="panel-body"><div class="profile-big-stat">${percentage}%<small>attendance rate</small></div><div class="stat-row"><span>Present</span><strong>${present}</strong></div><div class="stat-row"><span>Absent</span><strong>${absent}</strong></div><div class="stat-row"><span>Leave</span><strong>${leave}</strong></div><p class="section-note">Calculated as Present ÷ (Present + Absent). Pending and leave are excluded.</p></div></div>`:''}</div>
    ${learningHistoryHtml}`;
  $("backStudentsBtn").addEventListener("click",()=>navigate("students"));
  $("studentAttendanceExport")?.addEventListener("click",()=>exportCSV(`${student.studentId||student.id}-attendance.csv`,attendance.map(a=>({date:a.date,student:a.studentName,batch:a.batch,category:a.category,status:a.status,recordedBy:a.createdByName,correctionReason:a.correction?.reason||""}))));
  $("openStudentExams")?.addEventListener("click",()=>navigate("exams"));
}

function showAddStudentDialog() {
  const html = `
    <div class="form-grid">
      <label class="field full-span">Student name<input name="name" required maxlength="90"></label>
      <label class="field">Phone<input name="phone" inputmode="tel" maxlength="20" required></label>
      <label class="field">Joining date<input name="joiningDate" type="date" value="${todayISO()}" required></label>
      <label class="field">Batch<select name="batch"><option>Morning</option><option>Evening</option></select></label>
      <label class="field">Category<select name="category"><option>Beginner</option><option>Intermediate</option></select></label>
      <label class="field">Level<select name="level"><option>1</option><option>2</option><option>3</option></select></label>
      <label class="field">Monthly fee (₹)<input name="monthlyFee" type="number" min="0" step="1" value="3000" required></label>
      <label class="field full-span">Remarks<textarea name="remarks" rows="2" maxlength="500"></textarea></label>
    </div><p class="section-note">A sequential VBA student ID will be assigned automatically. Registration fees and monthly charges are not automatically created in this first release.</p>`;
  openDialog("Add student", html, "Create student", async (form) => {
    const name = String(form.get("name")).trim();
    if (!name) throw new Error("Enter a student name.");
    const counterRef = doc(db, "counters", "students");
    const newId = await runTransaction(db, async (tx) => {
      const counterSnap = await tx.get(counterRef);
      const next = (counterSnap.exists() ? Number(counterSnap.data().count || 0) : 0) + 1;
      const studentId = `VBA-${String(next).padStart(4,"0")}`;
      const studentRef = doc(db, "students", studentId);
      const data = {
        studentId, name, phone: String(form.get("phone")).trim(), batch: String(form.get("batch")),
        category: String(form.get("category")), classAccessKey: studentAccessKey(String(form.get("batch")), String(form.get("category"))), level: Number(form.get("level")),
        joiningDate: String(form.get("joiningDate")),
        status: "Active", remarks: String(form.get("remarks") || "").trim(),
        ...actor(), createdAt: serverTimestamp(), updatedAt: serverTimestamp()
      };
      const financeRef = doc(db, "studentFinancials", studentId);
      tx.set(counterRef, { count: next, updatedAt: serverTimestamp() });
      tx.set(studentRef, data);
      tx.set(financeRef, { monthlyFee:Number(form.get("monthlyFee")), registrationFee:500, studentId, updatedAt:serverTimestamp(), createdByUid:currentUser.uid });
      addAuditToTransaction(tx, "STUDENT_CREATED", "student", studentId, { name, batch: data.batch, category: data.category });
      return studentId;
    });
    globalSearchCache=null;
    toast(`Student ${newId} created.`);
    await navigate("students");
  });
}
async function changeStudentStatus(studentDocId, oldStatus) {
  const newStatus = oldStatus === "Active" ? "Discontinued" : "Active";
  const reason = prompt(`Reason for changing this student to ${newStatus}:`);
  if (!reason?.trim()) return toast("A reason is required; no change made.", true);
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, "students", studentDocId), {
      status: newStatus, statusReason: reason.trim(), updatedAt: serverTimestamp(), updatedByUid: currentUser.uid, updatedByName: currentProfile.name, updatedByEmail: currentProfile.email
    });
    addAuditToBatch(batch, "STUDENT_STATUS_CHANGED", "student", studentDocId, { from: oldStatus, to: newStatus, reason: reason.trim() });
    await batch.commit();
    toast(`Student marked ${newStatus.toLowerCase()}.`);
    await navigate("students");
  } catch (error) { showError(error, "Could not update student"); }
}

// --------------------------- Attendance ---------------------------
async function renderAttendance() {
  viewRoot.innerHTML = `
    <div class="page-intro"><div><h3>Class attendance</h3><p>Pending students are not counted as absent. Corrections create a new history entry.</p></div><span class="pill blue">Coach access</span></div>
    <div class="panel"><div class="panel-head"><h3>Select class</h3></div><div class="panel-body"><div class="attendance-controls">
      <label class="field">Date<input id="attDate" type="date" value="${todayISO()}"></label>
      <label class="field">Batch<select id="attBatch"><option>Morning</option><option>Evening</option></select></label>
      <label class="field">Category<select id="attCategory"><option>Beginner</option><option>Intermediate</option></select></label>
      <button id="loadAttendanceBtn" class="btn btn-primary">Load class</button>
    </div><p id="coachClassHint" class="section-note"></p></div></div>
    <div class="panel"><div class="panel-head"><h3 id="attendanceHeading">Students</h3><div class="toolbar"><button id="exportAttendanceBtn" class="btn btn-quiet btn-small">Export CSV</button><button id="saveAttendanceBtn" class="btn btn-primary">Save attendance</button></div></div><div id="attendanceStats" class="attendance-stats"></div><div id="attendanceList"><div class="empty-state">Choose a class and select Load class.</div></div></div>
    <p class="section-note">Every saved mark is a new entry. Corrections require an approver name and reason; the original remains in history.</p>`;
  const refreshCoachOptions = () => {
    const date = $("attDate").value || todayISO();
    const day = dayForISO(date);
    const allowed = coachAssignments().filter(k => k.startsWith(`${day}|`)).map(k => {
      const [, batch, category] = k.split("|"); return { batch, category };
    });
    const hint = $("coachClassHint");
    if (isCoach()) {
      const batches = [...new Set(allowed.map(x=>x.batch))];
      const previousBatch = $("attBatch").value;
      $("attBatch").innerHTML = batches.length ? batches.map(b=>`<option>${esc(b)}</option>`).join("") : '<option value="">No assigned classes today</option>';
      if (batches.includes(previousBatch)) $("attBatch").value = previousBatch;
      const cats = [...new Set(allowed.filter(x=>x.batch===$("attBatch").value).map(x=>x.category))];
      const previousCategory = $("attCategory").value;
      $("attCategory").innerHTML = cats.length ? cats.map(c=>`<option>${esc(c)}</option>`).join("") : '<option value="">No class</option>';
      if (cats.includes(previousCategory)) $("attCategory").value = previousCategory;
      hint.textContent = allowed.length ? `Showing only your assigned ${day} classes.` : `You have no class assignments for ${day}. Ask the owner to update your schedule.`;
    } else {
      hint.textContent = `Owner view · ${day}`;
    }
  };
  $("attDate").addEventListener("change", refreshCoachOptions);
  $("attBatch").addEventListener("change", refreshCoachOptions);
  refreshCoachOptions();
  $("loadAttendanceBtn").addEventListener("click", loadAttendanceClass);
  $("saveAttendanceBtn").addEventListener("click", saveAttendanceClass);
  $("exportAttendanceBtn").addEventListener("click", () => {
    if (!attendanceStudents.length) return toast("Load a class first.", true);
    exportCSV(`attendance-${attendanceContext.date}-${attendanceContext.batch}-${attendanceContext.category}.csv`, attendanceStudents.map(st=>({date:attendanceContext.date,studentId:st.studentId||st.id,name:st.name,batch:attendanceContext.batch,category:attendanceContext.category,status:attendanceLatest.get(st.id)?.status||"Pending"})));
  });
}
async function loadAttendanceClass() {
  const date = $("attDate").value;
  const batchName = $("attBatch").value;
  const category = $("attCategory").value;
  if (!date) return toast("Select a date.", true);
  if (!batchName || !category || !coachCanAccessClass(date,batchName,category)) return toast("You are not assigned to this weekday, batch and category.", true);
  attendanceContext = { date, batch: batchName, category };
  const key = assignmentKey(dayForISO(date), batchName, category);
  let studentSnap, attendanceSnap;
  if (isCoach()) {
    [studentSnap, attendanceSnap] = await Promise.all([
      getDocs(query(collection(db,"students"), where("classAccessKey","==",studentAccessKey(batchName,category)), where("status","==","Active"))),
      getDocs(query(collection(db,"attendanceEntries"), where("date","==",date), where("classKey","==",key)))
    ]);
  } else {
    [studentSnap, attendanceSnap] = await Promise.all([
      getDocs(query(collection(db,"students"), where("status","==","Active"))),
      getDocs(query(collection(db,"attendanceEntries"), where("date","==",date)))
    ]);
  }
  attendanceStudents = studentSnap.docs.map(s => ({ id:s.id, ...s.data() })).filter(s => s.batch === batchName && s.category === category).sort((a,b) => String(a.name).localeCompare(String(b.name)));
  attendanceLatest = new Map();
  attendanceSnap.forEach(s => {
    const d = s.data();
    if (d.batch !== batchName || d.category !== category) return;
    const previous = attendanceLatest.get(d.studentId);
    const tm = d.createdAt?.toMillis?.() || 0;
    if (!previous || tm >= previous.tm) attendanceLatest.set(d.studentId, { ...d, id: s.id, tm });
  });
  $("attendanceHeading").textContent = `${dayForISO(date)} · ${batchName} · ${category} · ${attendanceStudents.length} students`;
  const attendanceCounts = { Present:0, Absent:0, Leave:0, Pending:0 };
  attendanceStudents.forEach(st=>{ const mark=attendanceLatest.get(st.id)?.status || "Pending"; attendanceCounts[mark]=(attendanceCounts[mark]||0)+1; });
  const denominator = attendanceCounts.Present + attendanceCounts.Absent;
  const classPercent = denominator ? Math.round(attendanceCounts.Present/denominator*100) : 0;
  $("attendanceStats").innerHTML = `<div class="class-stat-row"><div><small>Class attendance rate</small><strong>${classPercent}%</strong></div><div><small>Present</small><strong>${attendanceCounts.Present}</strong></div><div><small>Absent</small><strong>${attendanceCounts.Absent}</strong></div><div><small>Leave</small><strong>${attendanceCounts.Leave}</strong></div><div><small>Pending</small><strong>${attendanceCounts.Pending}</strong></div></div>`;
  const host = $("attendanceList");
  if (!attendanceStudents.length) { host.innerHTML = '<div class="empty-state">No active students found in this class.</div>'; return; }
  host.innerHTML = attendanceStudents.map(s => {
    const previous = attendanceLatest.get(s.id); const value = previous?.status || "Pending";
    return `<div class="attendance-row"><div class="attendance-name"><strong>${esc(s.name)}</strong><small>${esc(s.studentId || s.id)} · ${esc(s.phone || "")}${previous ? ` · Previously marked ${esc(value)}` : " · Not marked yet"}</small></div><select data-attendance-student="${esc(s.id)}"><option ${value === "Pending" ? "selected" : ""}>Pending</option><option ${value === "Present" ? "selected" : ""}>Present</option><option ${value === "Absent" ? "selected" : ""}>Absent</option><option ${value === "Leave" ? "selected" : ""}>Leave</option></select></div>`;
  }).join("");
  toast("Assigned class loaded.");
}
async function saveAttendanceClass() {
  if (!attendanceContext.date || !attendanceStudents.length) return toast("Load a class first.", true);
  const selects = [...document.querySelectorAll("[data-attendance-student]")];
  const changes = [];
  for (const select of selects) {
    const student = attendanceStudents.find(s => s.id === select.dataset.attendanceStudent);
    const oldEntry = attendanceLatest.get(student.id);
    const newStatus = select.value;
    if (newStatus === "Pending") continue; // Pending means no attendance event; never erase an existing mark.
    if (oldEntry?.status === newStatus) continue;
    let correction = null;
    if (oldEntry) {
      const approverName = prompt(`Attendance correction for ${student.name}. Enter approver name:`);
      if (!approverName?.trim()) return toast("Correction cancelled: approver name is required.", true);
      const reason = prompt("Enter the reason for this correction:");
      if (!reason?.trim()) return toast("Correction cancelled: reason is required.", true);
      correction = { approverName: approverName.trim(), reason: reason.trim(), supersedesEntryId: oldEntry.id || null };
    }
    changes.push({ student, newStatus, correction });
  }
  if (!changes.length) return toast("No attendance changes to save.");
  if (changes.length * 2 > 450) return toast("Too many changes for one save. Split this class into smaller saves.", true);
  try {
    const batch = writeBatch(db);
    changes.forEach(({ student, newStatus, correction }) => {
      const entryRef = doc(collection(db, "attendanceEntries"));
      batch.set(entryRef, {
        studentId: student.id, studentCode: student.studentId || student.id, studentName: student.name,
        date: attendanceContext.date, batch: attendanceContext.batch, category: attendanceContext.category,
        classKey: assignmentKey(dayForISO(attendanceContext.date), attendanceContext.batch, attendanceContext.category),
        status: newStatus, isCorrection: !!correction, correction: correction || null,
        ...actor(), createdAt: serverTimestamp()
      });
      addAuditToBatch(batch, correction ? "ATTENDANCE_CORRECTED" : "ATTENDANCE_MARKED", "attendance", entryRef.id, {
        studentId: student.id, studentName: student.name, date: attendanceContext.date,
        status: newStatus, correction: correction || null
      });
    });
    await batch.commit();
    toast(`${changes.length} attendance entries saved.`);
    await loadAttendanceClass();
  } catch (error) { showError(error, "Could not save attendance"); }
}

// --------------------------- Money / payments ---------------------------
async function renderPayments() {
  if (!canOperateMoney()) return toast("No access to financial records.", true);
  const start = monthStartISO(); const end = todayISO();
  const snap = await getDocs(query(collection(db,"payments"),where("date",">=",start),where("date","<=",end)));
  const items = snap.docs.map(s=>({id:s.id,...s.data()}));
  viewRoot.innerHTML = `<div class="page-intro"><div><h3>Money & payment ledger</h3><p>Collections and reversals · historical entries are retained.</p></div><div class="toolbar"><button id="exportPaymentsBtn" class="btn btn-quiet">↓ Export CSV</button><button id="addPaymentBtn" class="btn btn-primary">+ Record money</button></div></div>
    <div class="metric-grid"><div class="metric"><div class="metric-label">Net collection this month</div><div class="metric-value" id="payNet">—</div><div class="metric-foot">Includes recorded reversals</div></div><div class="metric"><div class="metric-label">Payment entries</div><div class="metric-value">${items.length}</div><div class="metric-foot">This month to date</div></div><div class="metric"><div class="metric-label">Cash</div><div class="metric-value" id="payCash">—</div><div class="metric-foot">Net cash entries</div></div><div class="metric"><div class="metric-label">Upi / bank</div><div class="metric-value" id="payDigital">—</div><div class="metric-foot">Net digital entries</div></div></div>
    <div class="panel"><div class="panel-head"><h3>Payment entries</h3><div class="filter-row"><input id="paymentSearch" placeholder="Search customer or reference"><select id="paymentStream"><option value="all">All streams</option><option>Coaching</option><option>Membership</option><option>Hourly</option></select><select id="paymentSort"><option value="date-desc">Newest first</option><option value="date-asc">Oldest first</option><option value="amount-desc">Highest amount</option><option value="amount-asc">Lowest amount</option></select></div></div><div class="table-wrap"><table><thead><tr><th>Date</th><th>Customer</th><th>Stream</th><th>Type</th><th>Mode</th><th>Amount</th><th>Recorded by</th></tr></thead><tbody id="paymentRows"></tbody></table></div></div>
    <p class="section-note">Basic collection ledger. Monthly charges, allocations, invoice balances and bank reconciliation are not implemented in this release.</p>`;
  const net = items.reduce((sum,p)=>sum+Number(p.amount||0),0);
  $("payNet").textContent=money(net); $("payCash").textContent=money(items.filter(x=>x.mode==="Cash").reduce((sum,x)=>sum+Number(x.amount||0),0)); $("payDigital").textContent=money(items.filter(x=>x.mode!=="Cash").reduce((sum,x)=>sum+Number(x.amount||0),0));
  function paintPayments(){
    const term=$("paymentSearch").value.trim().toLowerCase(), stream=$("paymentStream").value, sort=$("paymentSort").value;
    const filtered=items.filter(p=>(stream==="all"||p.stream===stream)&&(`${p.customerName||""} ${p.studentCode||""} ${p.reference||""} ${p.remarks||""}`).toLowerCase().includes(term));
    filtered.sort((a,b)=>sort==="date-asc"?String(a.date).localeCompare(String(b.date)):sort==="amount-desc"?Number(b.amount)-Number(a.amount):sort==="amount-asc"?Number(a.amount)-Number(b.amount):String(b.date).localeCompare(String(a.date)));
    $("paymentRows").innerHTML=filtered.length?filtered.map(p=>`<tr><td>${prettyDate(p.date)}</td><td><strong>${esc(p.customerName)}</strong><small class="muted">${esc(p.studentCode||p.reference||"")}</small></td><td>${esc(p.stream)}</td><td><span class="pill ${p.kind==="reversal"?"red":"green"}">${p.kind==="reversal"?"Reversal":"Payment"}</span></td><td>${esc(p.mode)}</td><td><strong>${money(p.amount)}</strong></td><td>${esc(p.createdByName||"Staff")}</td></tr>`).join(""):'<tr><td colspan="7" class="empty-state">No matching entries.</td></tr>';
  }
  ["paymentSearch","paymentStream","paymentSort"].forEach(id=>$(id).addEventListener("input",paintPayments));
  paintPayments();
  $("addPaymentBtn").addEventListener("click",showPaymentDialog);
  $("exportPaymentsBtn").addEventListener("click",()=>exportCSV("payments.csv",items.map(p=>({date:p.date,customer:p.customerName,studentCode:p.studentCode,stream:p.stream,kind:p.kind,mode:p.mode,amount:p.amount,reference:p.reference,remarks:p.remarks,recordedBy:p.createdByName}))));
}

function showPaymentDialog() {
  const html = `
    <div class="form-grid">
      <label class="field full-span">Customer / student name<input name="customerName" required maxlength="100"></label>
      <label class="field">Student ID (optional)<input name="studentCode" maxlength="30"></label>
      <label class="field">Date<input name="date" type="date" value="${todayISO()}" required></label>
      <label class="field">Stream<select name="stream"><option>Coaching</option><option>Membership</option><option>Hourly</option></select></label>
      <label class="field">Entry type<select name="kind"><option value="payment">Payment received</option><option value="reversal">Payment reversal</option></select></label>
      <label class="field">Amount (₹)<input name="amount" type="number" min="1" step="1" required></label>
      <label class="field">Payment mode<select name="mode"><option>Cash</option><option>UPI</option><option>Bank transfer</option></select></label>
      <label class="field">Reference (optional)<input name="reference" maxlength="100" placeholder="UPI reference / receipt note"></label>
      <label class="field full-span">Reason / remarks<textarea name="remarks" rows="2" maxlength="500"></textarea></label>
    </div><p class="section-note">A reversal is saved as a separate negative entry. The original payment remains untouched. For a reversal, include the original receipt/reference in the remarks.</p>`;
  openDialog("Record payment", html, "Save ledger entry", async (form) => {
    const amountAbs = Number(form.get("amount"));
    if (!Number.isFinite(amountAbs) || amountAbs <= 0) throw new Error("Enter an amount greater than zero.");
    const kind = String(form.get("kind"));
    const remarks = String(form.get("remarks") || "").trim();
    if (kind === "reversal" && !remarks) throw new Error("A reason and original reference are required for reversals.");
    const ref = doc(collection(db, "payments"));
    const batch = writeBatch(db);
    batch.set(ref, {
      customerName: String(form.get("customerName")).trim(), studentCode: String(form.get("studentCode") || "").trim(),
      date: String(form.get("date")), stream: String(form.get("stream")), kind,
      amount: kind === "reversal" ? -amountAbs : amountAbs, mode: String(form.get("mode")),
      reference: String(form.get("reference") || "").trim(), remarks,
      ...actor(), createdAt: serverTimestamp()
    });
    addAuditToBatch(batch, kind === "reversal" ? "PAYMENT_REVERSED" : "PAYMENT_RECORDED", "payment", ref.id, { amount: kind === "reversal" ? -amountAbs : amountAbs, customerName: String(form.get("customerName")).trim(), stream: String(form.get("stream")) });
    await batch.commit();
    globalSearchCache=null;
    toast("Payment ledger entry saved.");
    await navigate("payments");
  });
}

// --------------------------- Court bookings ---------------------------
const COURTS = [1,2,3,4,5,6];
const BOOKING_HOURS = Array.from({length:17}, (_,i)=>i+5); // 05:00 through 21:00, closing at 22:00
const timeLabel = (hour) => `${String(hour).padStart(2,"0")}:00`;
const clockLabel = (hour) => `${((hour+11)%12)+1} ${hour<12?"AM":"PM"}`;
const slotDocumentId = (date, court, hour) => `${date}_C${court}_${String(hour).padStart(2,"0")}`;
function courtRate(date, hour) {
  if (hour >= 11 && hour < 15) return 300;
  if (hour >= 20) return 350;
  const day = new Date(`${date}T00:00:00`).getDay();
  return day === 0 || day === 6 ? 450 : 400;
}

// A membership is a standing rule ("Court 3, Mon–Sat, 17:00–18:00, from <start date>"). We apply the rule
// directly when drawing and booking the schedule, so a member's hour is blocked on EVERY matching day -
// not only on the days that were pre-written as slot records.
async function getActiveMemberships() {
  const snap = await getDocs(query(collection(db,"memberships"), where("status","==","Active")));
  return snap.docs.map(d => ({ id:d.id, ...d.data() }));
}
function membershipDayNumbers(m) {
  return Array.isArray(m.dayNumbers) && m.dayNumbers.length ? m.dayNumbers : (m.days||[]).map(d => WEEKDAYS.indexOf(d));
}
// A membership's current schedule applies from its start date, or from the day it was last re-scheduled.
const membershipFrom = (m) => (m.effectiveFrom && m.effectiveFrom > (m.startDate||"")) ? m.effectiveFrom : (m.startDate||"");
function membershipCovers(m, date, court, hour) {
  if (m.status !== "Active" || Number(m.court) !== Number(court)) return false;
  if (membershipFrom(m) && date < membershipFrom(m)) return false;
  if (hour < Number(m.startHour) || hour >= Number(m.endHour)) return false;
  return membershipDayNumbers(m).includes(new Date(`${date}T00:00:00`).getDay());
}
async function loadDayReservations(date, knownMemberships) {
  const [slotSnap, memberships] = await Promise.all([
    getDocs(query(collection(db,"courtSlots"), where("date","==",date))),
    knownMemberships || getActiveMemberships()
  ]);
  const slots = new Map(slotSnap.docs.map(s => [s.id, { id:s.id, ...s.data() }]));
  function lookup(court, hour) {
    const id = slotDocumentId(date, court, hour), slot = slots.get(id);
    if (slot?.status === "booked") return { kind:"booked", id, slot, court, hour, date };
    const skipped = (mid) => slot?.skippedMembershipId === mid;
    if (slot?.status === "membership" && !skipped(slot.membershipId)) {
      return { kind:"membership", id, slot, court, hour, date, membership: memberships.find(m => m.id === slot.membershipId) || null };
    }
    const rule = memberships.find(m => membershipCovers(m, date, court, hour) && !skipped(m.id));
    if (rule) return { kind:"membership", id, slot, court, hour, date, membership: rule };
    const upcoming = memberships.find(m => Number(m.court) === Number(court) && membershipFrom(m) && date < membershipFrom(m) && hour >= Number(m.startHour) && hour < Number(m.endHour) && membershipDayNumbers(m).includes(new Date(`${date}T00:00:00`).getDay()));
    return { kind:"free", id, slot, court, hour, date, upcoming };
  }
  return { date, lookup, memberships, slots };
}
const reservationName = (res) => res.kind === "booked" ? (res.slot.customerName || "Booked") : (res.membership?.name || res.slot?.membershipName || "Membership");
function courtCounts(day, court) {
  let booked = 0, membership = 0;
  BOOKING_HOURS.forEach(h => { const k = day.lookup(court,h).kind; if (k === "booked") booked++; else if (k === "membership") membership++; });
  return { booked, membership, used: booked + membership, free: BOOKING_HOURS.length - booked - membership };
}

let courtState = { date: todayISO(), court: 1, day: null };
async function renderCourts() {
  if (!canOperateCourts()) return toast("No access to court bookings.", true);
  courtState = { date: todayISO(), court: 1, day: null };
  viewRoot.innerHTML = `<div class="page-intro"><div><h3>Court bookings</h3><p>Pick a day and a court, then tap any hour. Free hours open a booking form; taken hours show who has them and let you cancel.</p></div><div class="toolbar"><span class="pill gold">6 courts · 5 AM–10 PM</span><button id="exportCourtBookingsBtn" class="btn btn-quiet">↓ Export CSV</button></div></div>
    <div class="panel court-panel">
      <div class="court-controls">
        <div class="date-stepper"><button id="courtPrevDay" class="icon-btn" type="button" aria-label="Previous day">‹</button><input id="courtDate" type="date" value="${courtState.date}"><button id="courtNextDay" class="icon-btn" type="button" aria-label="Next day">›</button><button id="courtToday" class="btn btn-quiet btn-small" type="button">Today</button><button id="reloadCourts" class="btn btn-quiet btn-small" type="button">Refresh</button></div>
        <div id="courtDateLabel" class="court-date-label"></div>
      </div>
      <div id="courtTabs" class="court-tabs" role="tablist" aria-label="Courts"></div>
      <div class="court-legend"><span><i class="legend-dot free-dot"></i>Available</span><span><i class="legend-dot booked-dot"></i>Hourly booking</span><span><i class="legend-dot membership-dot"></i>Membership</span><span id="courtSummary" class="court-summary-inline"></span></div>
      <div id="courtGrid" class="court-timeline"><div class="loading">Loading court…</div></div>
    </div>`;
  const setDate = (iso) => { $("courtDate").value = iso; loadCourtGrid(); };
  $("courtDate").addEventListener("change", () => { if ($("courtDate").value) loadCourtGrid(); });
  $("courtPrevDay").addEventListener("click", () => setDate(addDaysISO($("courtDate").value || todayISO(), -1)));
  $("courtNextDay").addEventListener("click", () => setDate(addDaysISO($("courtDate").value || todayISO(), 1)));
  $("courtToday").addEventListener("click", () => setDate(todayISO()));
  $("reloadCourts").addEventListener("click", loadCourtGrid);
  $("exportCourtBookingsBtn").addEventListener("click", async () => {
    const snap = await getDocs(collection(db,"courtBookings"));
    exportCSV("court-bookings.csv", snap.docs.map(d => { const b = d.data(); return { date:b.date, court:b.court, startTime:b.startTime, endTime:b.endTime, customer:b.customerName, phone:b.phone, amount:b.amount, paymentStatus:b.paymentStatus, status:b.status, createdBy:b.createdByName }; }));
  });
  await loadCourtGrid();
}
async function loadCourtGrid() {
  const date = $("courtDate")?.value;
  if (!date) return;
  try {
    courtState.date = date;
    courtState.day = await loadDayReservations(date);
    paintCourt();
  } catch (error) { showError(error, "Could not load court schedule"); }
}
function paintCourt() {
  const { date, day } = courtState;
  if (!day || !$("courtGrid")) return;
  const court = courtState.court;
  $("courtDateLabel").textContent = new Date(`${date}T00:00:00`).toLocaleDateString("en-IN", { weekday:"long", day:"numeric", month:"long" }) + (date === todayISO() ? " · Today" : "");
  $("courtTabs").innerHTML = COURTS.map(c => { const n = courtCounts(day, c); return `<button type="button" role="tab" aria-selected="${c===court}" class="court-tab ${c===court?"active":""}" data-court="${c}"><strong>Court ${c}</strong><small>${n.free} free</small><span class="court-tab-bar"><i style="width:${Math.round(n.used/BOOKING_HOURS.length*100)}%"></i></span></button>`; }).join("");
  $("courtTabs").querySelectorAll("[data-court]").forEach(btn => btn.addEventListener("click", () => { courtState.court = Number(btn.dataset.court); paintCourt(); }));
  const n = courtCounts(day, court);
  $("courtSummary").innerHTML = `<b>${n.free}</b> free · <b>${n.booked}</b> hourly · <b>${n.membership}</b> membership`;
  const nowHour = new Date().getHours(), today = todayISO();
  $("courtGrid").innerHTML = BOOKING_HOURS.map(hour => {
    const res = day.lookup(court, hour);
    const past = date < today || (date === today && hour < nowHour);
    let title, sub, tag;
    if (res.kind === "booked") {
      title = res.slot.customerName || "Booked";
      sub = `${esc(res.slot.paymentStatus || "Unpaid")} · ${money(res.slot.amount)}${res.slot.phone ? " · " + esc(res.slot.phone) : ""}`;
      tag = '<span class="pill gold">Hourly</span>';
    } else if (res.kind === "membership") {
      const m = res.membership;
      title = m?.name || res.slot?.membershipName || "Membership";
      sub = m ? `${esc(m.type || "Membership")} · ${m.memberCount || 1} ${(m.memberCount||1)===1?"person":"people"}` : "Recurring membership";
      tag = '<span class="pill blue">Membership</span>';
    } else {
      title = "Available"; sub = money(courtRate(date, hour)) + (res.upcoming ? ` · "${esc(res.upcoming.name)}" membership starts ${prettyDate(membershipFrom(res.upcoming))}` : ""); tag = '<span class="tl-add">Book</span>';
    }
    return `<button type="button" class="tl-row is-${res.kind} ${past?"is-past":""}" data-hour="${hour}"><span class="tl-time"><strong>${clockLabel(hour)}</strong><small>${timeLabel(hour)}–${timeLabel(hour+1)}</small></span><span class="tl-main"><strong>${esc(title)}</strong><small>${sub}</small></span>${tag}</button>`;
  }).join("");
  $("courtGrid").querySelectorAll("[data-hour]").forEach(btn => btn.addEventListener("click", () => openCourtSlot(day.lookup(court, Number(btn.dataset.hour)))));
}
function openCourtSlot(res) {
  if (res.kind === "free") return showBookingDialog(res.date, res.court, res.hour);
  if (res.kind === "booked") return showHourlyDetails(res);
  return showMembershipSlotDetails(res);
}
function showBookingDialog(date, court, hour) {
  const amount = courtRate(date,hour);
  const html = `
    <div class="slot-head"><strong>Court ${court} · ${clockLabel(hour)}–${clockLabel(hour+1)}</strong><span>${prettyDate(date)} · Rate <b>${money(amount)}</b></span></div>
    <div class="form-grid">
      <label class="field full-span">Customer name<input name="customerName" required maxlength="100" autofocus></label>
      <label class="field">Phone<input name="phone" maxlength="20" inputmode="tel"></label>
      <label class="field">Payment<select name="paymentStatus"><option>Unpaid</option><option>Paid</option></select></label>
      <label class="field full-span">Remarks<input name="remarks" maxlength="300" placeholder="Optional"></label>
    </div><p class="section-note">If another staff member books this hour first, or a membership holds it, the save is rejected.</p>`;
  openDialog("Book court", html, "Confirm booking", async (form) => {
    const customerName = String(form.get("customerName")).trim();
    if (!customerName) throw new Error("Enter a customer name.");
    const memberships = await getActiveMemberships();
    const slotId = slotDocumentId(date,court,hour);
    const slotRef = doc(db,"courtSlots",slotId);
    const bookingRef = doc(collection(db,"courtBookings"));
    const eventRef = doc(collection(db,"courtBookingEvents"));
    const auditRef = doc(collection(db,"auditLogs"));
    const paymentRef = doc(collection(db,"payments"));
    const paymentStatus = String(form.get("paymentStatus"));
    await runTransaction(db, async (tx) => {
      const slotSnap = await tx.get(slotRef);
      const existing = slotSnap.exists() ? slotSnap.data() : null;
      if (existing?.status === "booked") throw new Error("That court-hour has just been booked. Refresh the calendar.");
      if (existing?.status === "membership" && existing.skippedMembershipId !== existing.membershipId) throw new Error("This court-hour is reserved by a recurring membership.");
      const rule = memberships.find(m => membershipCovers(m,date,court,hour) && existing?.skippedMembershipId !== m.id);
      if (rule) throw new Error(`This court-hour is held by the membership "${rule.name}".`);
      const booking = {
        date, court, startHour:hour, startTime:timeLabel(hour), endTime:timeLabel(hour+1),
        customerName, phone:String(form.get("phone")||"").trim(), amount, paymentStatus,
        status:"Booked", remarks:String(form.get("remarks")||"").trim(), ...actor(), createdAt:serverTimestamp()
      };
      tx.set(bookingRef, booking);
      tx.set(slotRef, {
        date, court, startHour:hour, status:"booked", activeBookingId:bookingRef.id,
        customerName, phone:booking.phone, amount, paymentStatus,
        createdAt:serverTimestamp(), updatedAt:serverTimestamp(), ...actor()
      }, { merge:true });
      tx.set(eventRef, { type:"BOOKED", bookingId:bookingRef.id, slotId, date, court, startTime:timeLabel(hour), ...auditActor(), createdAt:serverTimestamp() });
      tx.set(auditRef, { action:"COURT_BOOKED", targetType:"courtBooking", targetId:bookingRef.id, details:{date,court,startTime:timeLabel(hour),customerName,amount}, ...auditActor(), createdAt:serverTimestamp() });
      if (paymentStatus === "Paid") {
        tx.set(paymentRef, { customerName, date, stream:"Hourly", kind:"payment", amount, mode:"Cash", reference:`Court ${court} ${timeLabel(hour)}`, remarks:`Payment collected while booking. Booking ID ${bookingRef.id}`, bookingId:bookingRef.id, ...actor(), createdAt:serverTimestamp() });
      }
    });
    globalSearchCache=null;
    toast(`Court ${court} booked for ${customerName}.`);
    await loadCourtGrid();
  });
}
const detailRow = (label, value) => `<div class="detail-row"><span>${label}</span><strong>${value || "—"}</strong></div>`;
const stampText = (ts) => ts?.toDate ? ts.toDate().toLocaleString("en-IN", { day:"2-digit", month:"short", hour:"2-digit", minute:"2-digit" }) : "—";
async function showHourlyDetails(res) {
  const { slot } = res;
  let booking = null;
  try { if (slot.activeBookingId) { const snap = await getDoc(doc(db,"courtBookings",slot.activeBookingId)); booking = snap.exists() ? snap.data() : null; } } catch (e) { /* details still show from the slot */ }
  const paid = (slot.paymentStatus || "Unpaid") === "Paid";
  const html = `<div class="slot-head"><strong>Court ${res.court} · ${clockLabel(res.hour)}–${clockLabel(res.hour+1)}</strong><span>${prettyDate(res.date)} · <span class="pill gold">Hourly booking</span></span></div>
    <div class="detail-card">
      ${detailRow("Booked by (customer)", esc(slot.customerName))}
      ${detailRow("Phone", esc(slot.phone))}
      ${detailRow("Amount", money(slot.amount))}
      ${detailRow("Payment", `<span class="pill ${paid?"green":"red"}">${esc(slot.paymentStatus||"Unpaid")}</span>`)}
      ${detailRow("Remarks", esc(booking?.remarks))}
      ${detailRow("Entered by staff", esc(slot.createdByName || booking?.createdByName))}
      ${detailRow("Entered at", stampText(booking?.createdAt || slot.createdAt))}
    </div>
    <label class="field">Reason for cancelling<input name="reason" maxlength="200" placeholder="Required to cancel this booking"></label>
    ${paid ? '<p class="section-note">This booking was paid. Cancelling frees the court but keeps the payment record - refund the customer separately.</p>' : ""}`;
  openDialog("Booking details", html, "Cancel booking", async (form) => {
    await cancelCourtSlot(res.id, slot.activeBookingId, String(form.get("reason")||""));
  });
  dialogSubmit.classList.add("danger-action");
  $("dialogCancel").textContent = "Keep booking";
}
async function cancelCourtSlot(slotId, bookingId, reason) {
  reason = String(reason||"").trim();
  if (!reason) throw new Error("Cancellation requires a reason.");
  const slotRef = doc(db,"courtSlots",slotId);
  const eventRef = doc(collection(db,"courtBookingEvents"));
  const auditRef = doc(collection(db,"auditLogs"));
  await runTransaction(db, async (tx) => {
    const slotSnap = await tx.get(slotRef);
    if (!slotSnap.exists() || slotSnap.data().status !== "booked" || slotSnap.data().activeBookingId !== bookingId) throw new Error("This booking is no longer active. Refresh the calendar.");
    const slot = slotSnap.data();
    tx.update(slotRef, { status:"free", activeBookingId:null, paymentStatus:slot.paymentStatus, updatedAt:serverTimestamp(), cancelledAt:serverTimestamp(), cancellationReason:reason, updatedByUid:currentUser.uid, updatedByName:currentProfile.name, updatedByEmail:currentProfile.email });
    tx.set(eventRef, { type:"CANCELLED", bookingId, slotId, date:slot.date, court:slot.court, reason, ...auditActor(), createdAt:serverTimestamp() });
    tx.set(auditRef, { action:"COURT_BOOKING_CANCELLED", targetType:"courtBooking", targetId:bookingId, details:{slotId,reason}, ...auditActor(), createdAt:serverTimestamp() });
  });
  globalSearchCache=null;
  toast("Booking cancelled. The booking history was retained.");
  await loadCourtGrid();
}
function showMembershipSlotDetails(res) {
  const m = res.membership, slot = res.slot || {};
  const name = m?.name || slot.membershipName || "Membership";
  const people = (m?.memberNames || []).filter(Boolean);
  const html = `<div class="slot-head"><strong>Court ${res.court} · ${clockLabel(res.hour)}–${clockLabel(res.hour+1)}</strong><span>${prettyDate(res.date)} · <span class="pill blue">Membership</span></span></div>
    <div class="detail-card">
      ${detailRow("Held by", esc(name))}
      ${detailRow("Type", esc(m?.type))}
      ${detailRow("People", people.length ? esc(people.join(", ")) : `${m?.memberCount || slot.memberCount || 1}`)}
      ${m ? detailRow("Repeats", `${esc((m.days||[]).map(d=>d.slice(0,3)).join(", "))} · ${timeLabel(m.startHour)}–${timeLabel(m.endHour)}`) : ""}
      ${m ? detailRow("Since", prettyDate(m.startDate)) : ""}
      ${m ? detailRow("Period fee", money(m.amount)) : ""}
      ${detailRow("Set up by", esc(m?.createdByName || slot.createdByName))}
    </div>
    <label class="field">Reason<input name="reason" maxlength="200" placeholder="Required for either option below"></label>
    <div class="membership-actions"><button type="button" id="viewMembershipBtn" class="btn btn-quiet btn-small">View full group details →</button><button type="button" id="endMembershipBtn" class="btn btn-danger btn-small">End whole membership…</button><span class="section-note">"Cancel this day only" frees just ${prettyDate(res.date)}, ${clockLabel(res.hour)}. The membership carries on afterwards.</span></div>`;
  openDialog("Membership details", html, "Cancel this day only", async (form) => {
    await skipMembershipSlot(res, String(form.get("reason")||""));
  });
  dialogSubmit.classList.add("danger-action");
  $("dialogCancel").textContent = "Close";
  $("viewMembershipBtn").addEventListener("click", async () => {
    const id = m?.id || slot.membershipId;
    if (!id) return toast("This hold has no membership attached.", true);
    dialog.close();
    await navigate("memberships");
    await renderMembershipProfile(id);
  });
  $("endMembershipBtn").addEventListener("click", async () => {
    const reason = dialogForm.elements.reason.value.trim();
    const id = m?.id || slot.membershipId;
    if (!id) return toast("This hold has no membership attached.", true);
    if (!reason) return toast("Enter a reason first.", true);
    if (!confirm(`End "${name}" and release all its future court-hours?`)) return;
    dialog.close();
    await cancelMembership(id, reason, true);
  });
}
async function skipMembershipSlot(res, reason) {
  reason = reason.trim();
  if (!reason) throw new Error("Enter a reason.");
  const mid = res.membership?.id || res.slot?.membershipId;
  if (!mid) throw new Error("This hold has no membership attached.");
  const slotRef = doc(db,"courtSlots",res.id), eventRef = doc(collection(db,"courtBookingEvents")), auditRef = doc(collection(db,"auditLogs"));
  await runTransaction(db, async (tx) => {
    tx.set(slotRef, { date:res.date, court:res.court, startHour:res.hour, status:"free", skippedMembershipId:mid, skipReason:reason, activeBookingId:null, updatedAt:serverTimestamp(), ...actor() }, { merge:true });
    tx.set(eventRef, { type:"MEMBERSHIP_DAY_RELEASED", membershipId:mid, slotId:res.id, date:res.date, court:res.court, reason, ...auditActor(), createdAt:serverTimestamp() });
    tx.set(auditRef, { action:"MEMBERSHIP_DAY_RELEASED", targetType:"membership", targetId:mid, details:{slotId:res.id,date:res.date,court:res.court,hour:res.hour,reason}, ...auditActor(), createdAt:serverTimestamp() });
  });
  toast("That hour is released for this day only.");
  await loadCourtGrid();
}

// --------------------------- Shared utilities and global search ---------------------------
function exportCSV(filename, rows) {
  if (!rows?.length) return toast("There are no rows to export.", true);
  const columns=[...new Set(rows.flatMap(row=>Object.keys(row)))];
  const quote=value=>`"${String(value??"").replace(/"/g,'""')}"`;
  const csv=[columns.map(quote).join(","),...rows.map(row=>columns.map(key=>quote(row[key])).join(","))].join("\r\n");
  const blob=new Blob(["\uFEFF"+csv],{type:"text/csv;charset=utf-8;"});
  const url=URL.createObjectURL(blob); const link=document.createElement("a"); link.href=url; link.download=filename; document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url);
  toast(`Exported ${rows.length} rows.`);
}
function feePill(status) {
  const cls=status==="Paid"?"green":status==="Overdue"?"red":status==="Due Today"?"gold":status==="Partially Paid"?"blue":"";
  return `<span class="pill ${cls}">${esc(status)}</span>`;
}
function statusMark(status) {
  const cls=status==="Present"||status==="Pass"?"green":status==="Absent"||status==="Fail"?"red":status==="Leave"?"gold":"";
  return `<span class="pill ${cls}">${esc(status||"—")}</span>`;
}
function getFeeInfo(student,payments=[]) {
  const today=todayISO(); const monthlyFee=Number(student.monthlyFee||0);
  if(!student.joiningDate||!monthlyFee)return {status:"Not configured",paid:0,balance:monthlyFee,dueDate:""};
  const now=new Date(`${today}T00:00:00`), join=new Date(`${student.joiningDate}T00:00:00`);
  const day=Math.min(join.getDate(),new Date(now.getFullYear(),now.getMonth()+1,0).getDate());
  const dueDate=`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}-${String(day).padStart(2,"0")}`;
  const paid=payments.filter(p=>(p.studentCode===student.studentId||p.studentCode===student.id)&&p.stream==="Coaching"&&p.date>=monthStartISO()&&p.date<=today).reduce((sum,p)=>sum+Number(p.amount||0),0);
  const balance=Math.max(0,monthlyFee-paid);
  const diff=Math.round((new Date(`${dueDate}T00:00:00`)-now)/86400000);
  let status="Overdue";
  if(balance===0)status="Paid";
  else if(paid>0)status="Partially Paid";
  else if(diff===0)status="Due Today";
  else if(diff>0&&diff<=3)status="Upcoming Due";
  else if(diff>3)status="Not due";
  return {status,paid:Math.max(0,paid),balance,dueDate};
}
async function getFeeSummary(activeStudents) {
  const start=monthStartISO(),end=todayISO();
  const snap=await getDocs(query(collection(db,"payments"),where("date",">=",start),where("date","<=",end)));
  const payments=snap.docs.map(d=>d.data()).filter(p=>p.stream==="Coaching");
  const counts={paid:0,partial:0,overdue:0,upcoming:0,today:0};
  activeStudents.forEach(st=>{const status=getFeeInfo(st,payments).status;if(status==="Paid")counts.paid++;else if(status==="Partially Paid")counts.partial++;else if(status==="Overdue")counts.overdue++;else if(status==="Due Today")counts.today++;else counts.upcoming++;});
  return counts;
}
let globalSearchTimer=null;
let globalSearchCache=null;
const globalSearchInput=$("globalSearch");
const globalSearchResults=$("globalSearchResults");
if(globalSearchInput){
  globalSearchInput.addEventListener("input",()=>{
    clearTimeout(globalSearchTimer); const term=globalSearchInput.value.trim().toLowerCase();
    if(term.length<2){globalSearchResults.classList.add("hidden");globalSearchResults.innerHTML="";return;}
    globalSearchTimer=setTimeout(async()=>{
      try{
        if(!globalSearchCache){
          const jobs=[getStudents(),canOperateCourts()?getDocs(query(collection(db,"courtBookings"),orderBy("createdAt","desc"),limit(150))):Promise.resolve({docs:[]}),canOperateMoney()?getDocs(query(collection(db,"payments"),orderBy("createdAt","desc"),limit(150))):Promise.resolve({docs:[]})];
          const [studentRecords,bookingSnap,paymentSnap]=await Promise.all(jobs);
          globalSearchCache={students:studentRecords,bookings:bookingSnap.docs.map(d=>({id:d.id,...d.data()})),payments:paymentSnap.docs.map(d=>d.data())};
        }
        const matches=globalSearchCache.students.filter(st=>`${st.name||""} ${st.studentId||st.id} ${st.phone||""} ${st.batch||""} ${st.category||""}`.toLowerCase().includes(term)).slice(0,6);
        let resultHTML=matches.map(st=>`<button class="global-result" data-global-student="${esc(st.id)}"><strong>${esc(st.name)}</strong><small>Student · ${esc(st.studentId||st.id)} · ${esc(st.batch)} · ${esc(st.category)}</small></button>`).join("");
        const bookingMatches=globalSearchCache.bookings.filter(b=>`${b.customerName||""} ${b.phone||""} Court ${b.court||""} ${b.date||""}`.toLowerCase().includes(term)).slice(0,4);
        resultHTML+=bookingMatches.map(b=>`<button class="global-result" data-global-booking="${esc(b.date)}"><strong>${esc(b.customerName||"Court booking")}</strong><small>Booking · Court ${esc(b.court)} · ${esc(b.date)} · ${esc(b.startTime||"")}</small></button>`).join("");
        const paymentMatches=globalSearchCache.payments.filter(pay=>`${pay.customerName||""} ${pay.studentCode||""} ${pay.reference||""}`.toLowerCase().includes(term)).slice(0,4);
        resultHTML+=paymentMatches.map(pay=>`<button class="global-result" data-global-payment="1"><strong>${esc(pay.customerName||"Payment")}</strong><small>Payment · ${esc(pay.studentCode||pay.reference||"")} · ${money(pay.amount)}</small></button>`).join("");
        globalSearchResults.innerHTML=resultHTML||'<div class="global-empty">No matching records</div>';
        globalSearchResults.classList.remove("hidden");
        globalSearchResults.querySelectorAll("[data-global-student]").forEach(btn=>btn.addEventListener("click",()=>{globalSearchResults.classList.add("hidden");globalSearchInput.value="";renderStudentProfile(btn.dataset.globalStudent);}));
        globalSearchResults.querySelectorAll("[data-global-booking]").forEach(btn=>btn.addEventListener("click",()=>{globalSearchResults.classList.add("hidden");globalSearchInput.value="";navigate("courts");}));
        globalSearchResults.querySelectorAll("[data-global-payment]").forEach(btn=>btn.addEventListener("click",()=>{globalSearchResults.classList.add("hidden");globalSearchInput.value="";navigate("payments");}));
      }catch(error){showError(error,"Search failed");}
    },220);
  });
  document.addEventListener("click",e=>{if(!e.target.closest(".global-search-wrap"))globalSearchResults.classList.add("hidden");});
}
$("notificationButton")?.addEventListener("click",()=>navigate("notifications"));

// --------------------------- Owner-only court occupancy ---------------------------
async function renderOccupancy() {
  if(!isOwner())return toast("Owner access required.",true);
  viewRoot.innerHTML=`<div class="page-intro"><div><h3>Court occupancy</h3><p>Read-only view of utilisation across all six courts. Booking and cancellation stay in Court bookings.</p></div><div class="toolbar"><input id="occupancyDate" type="date" value="${todayISO()}"><button id="refreshOccupancy" class="btn btn-quiet">Refresh</button><button id="exportOccupancy" class="btn btn-quiet">↓ Export CSV</button></div></div><div id="occupancyContent"><div class="loading">Loading occupancy…</div></div>`;
  $("occupancyDate").addEventListener("change",loadOccupancy);$("refreshOccupancy").addEventListener("click",loadOccupancy);$("exportOccupancy").addEventListener("click",async()=>{const date=$("occupancyDate").value;const day=await loadDayReservations(date);const byCourt=COURTS.map(court=>{const booked=BOOKING_HOURS.map(hour=>day.lookup(court,hour)).filter(x=>x.kind!=="free");return {date,court,occupiedHours:booked.length,availableHours:BOOKING_HOURS.length-booked.length,utilisationPercent:Math.round(booked.length/BOOKING_HOURS.length*100),reservations:booked.map(reservationName).join(" | ")};});exportCSV(`court-occupancy-${date}.csv`,byCourt);});await loadOccupancy();
}
async function loadOccupancy(){
  const date=$("occupancyDate")?.value;if(!date)return;
  const day=await loadDayReservations(date);let total=0;
  const courts=COURTS.map(court=>{const booked=BOOKING_HOURS.map(hour=>({hour,res:day.lookup(court,hour)})).filter(x=>x.res.kind!=="free");total+=booked.length;return {court,booked,percent:Math.round(booked.length/BOOKING_HOURS.length*100)};});
  const available=COURTS.length*BOOKING_HOURS.length-total;
  $("occupancyContent").innerHTML=`<div class="metric-grid"><div class="metric"><div class="metric-label">OccUPIed court-hours</div><div class="metric-value">${total}</div><div class="metric-foot">Of ${COURTS.length*BOOKING_HOURS.length} available hours</div></div><div class="metric"><div class="metric-label">Available court-hours</div><div class="metric-value">${available}</div><div class="metric-foot">Across six courts</div></div><div class="metric"><div class="metric-label">Overall utilisation</div><div class="metric-value">${Math.round(total/(COURTS.length*BOOKING_HOURS.length)*100)}%</div><div class="metric-foot">Selected date · ${prettyDate(date)}</div></div><div class="metric"><div class="metric-label">Courts in use</div><div class="metric-value">${courts.filter(c=>c.booked.length).length}/6</div><div class="metric-foot">At least one booked hour</div></div></div><div class="occupancy-grid">${courts.map(c=>`<div class="panel occupancy-card"><div class="panel-head"><h3>Court ${c.court}</h3><span class="pill ${c.percent?"gold":"green"}">${c.percent}% utilised</span></div><div class="panel-body"><div class="occupancy-track"><span style="width:${c.percent}%"></span></div><div class="stat-row"><span>Reserved hours</span><strong>${c.booked.length}</strong></div><div class="stat-row"><span>Free hours</span><strong>${BOOKING_HOURS.length-c.booked.length}</strong></div><div class="occupancy-times">${c.booked.length?c.booked.map(x=>`<span class="pill ${x.res.kind==="membership"?"blue":"gold"}">${timeLabel(x.hour)} · ${esc(reservationName(x.res))}</span>`).join(""):'<span class="section-note">No reservations for this date.</span>'}</div></div></div>`).join("")}</div><p class="section-note">This screen is informational only. To create or cancel a reservation, use Court bookings.</p>`;
}

// --------------------------- Examinations ---------------------------
const EXAM_COUNTS={Beginner:{1:5,2:5,3:4},Intermediate:{1:4,2:7}};
async function renderExams(){
  if(!(isOwner()||isCoach()))return toast("Coach or owner access required.",true);
  const students=(await getStudents()).filter(s=>s.status==="Active");
  const classKeys=[...new Set(students.map(s=>`${s.batch}|${s.category}`))].sort();
  viewRoot.innerHTML=`<div class="page-intro"><div><h3>Examinations</h3><p>Record Pass / Fail / Not Tested attempts. Retests are new entries; earlier results remain in history.</p></div><button id="exportExamsBtn" class="btn btn-quiet">↓ Export CSV</button></div><div class="panel"><div class="panel-head"><h3>Record an examination attempt</h3></div><div class="panel-body"><form id="examForm" class="form-grid"><label class="field">Class<select id="examClass"><option value="all">All classes</option>${classKeys.map(k=>`<option value="${esc(k)}">${esc(k.replace("|"," · "))}</option>`).join("")}</select></label><label class="field">Find student<input id="examStudentSearch" type="search" placeholder="Type a name or ID" autocomplete="off"></label><label class="field full-span"><span>Student <small id="examStudentCount"></small></span><select name="studentId" id="examStudent" required></select></label><label class="field">Level<select name="level" id="examLevel" required></select></label><label class="field">Test<select name="testNumber" id="examTest" required></select></label><label class="field">Result<select name="result"><option>Pass</option><option>Fail</option><option>Not Tested</option></select></label><label class="field">Retest date (required for Fail)<input type="date" name="retestDate" id="examRetest"></label><label class="field full-span">Remarks<input name="remarks" maxlength="300" placeholder="Optional notes"></label><div class="full-span"><button class="btn btn-primary" id="examSubmit" type="submit" ${students.length?"":"disabled"}>Save attempt</button></div></form></div></div><div class="panel"><div class="panel-head"><h3>Recent attempts</h3><div class="toolbar"><input id="examSearch" placeholder="Search student"><select id="examClassFilter"><option value="all">All classes</option>${classKeys.map(k=>`<option value="${esc(k)}">${esc(k.replace("|"," · "))}</option>`).join("")}</select><select id="examResultFilter"><option value="all">All results</option><option>Pass</option><option>Fail</option><option>Not Tested</option></select></div></div><div class="table-wrap"><table><thead><tr><th>Date</th><th>Student</th><th>Class</th><th>Level</th><th>Test</th><th>Result</th><th>Retest</th><th>Recorded by</th></tr></thead><tbody id="examRows"></tbody></table></div></div>`;
  function updateExamOptions(){const student=students.find(s=>s.id===$("examStudent").value);const cat=student?.category||"Beginner";const levels=Object.keys(EXAM_COUNTS[cat]||{1:5}).map(Number);$("examLevel").innerHTML=levels.map(l=>`<option value="${l}">Level ${l}</option>`).join("");updateTests();}
  function updateTests(){const student=students.find(s=>s.id===$("examStudent").value);const count=EXAM_COUNTS[student?.category||"Beginner"]?.[Number($("examLevel").value)]||5;$("examTest").innerHTML=Array.from({length:count},(_,i)=>`<option value="${i+1}">Test ${i+1}</option>`).join("");}
  function fillStudents(){
    const cls=$("examClass").value,term=$("examStudentSearch").value.toLowerCase().trim(),previous=$("examStudent").value;
    const list=students.filter(st=>(cls==="all"||`${st.batch}|${st.category}`===cls)&&`${st.name||""} ${st.studentId||st.id}`.toLowerCase().includes(term));
    $("examStudent").innerHTML=list.length?list.map(st=>`<option value="${esc(st.id)}">${esc(st.name)} · ${esc(st.studentId||st.id)} · ${esc(st.batch)} ${esc(st.category)}</option>`).join(""):'<option value="">No students match</option>';
    if(list.some(st=>st.id===previous))$("examStudent").value=previous;
    $("examStudentCount").textContent=`(${list.length} of ${students.length})`;
    $("examSubmit").disabled=!list.length;
    if(list.length)updateExamOptions();else{$("examLevel").innerHTML="";$("examTest").innerHTML="";}
  }
  $("examClass").addEventListener("change",fillStudents);$("examStudentSearch").addEventListener("input",fillStudents);
  $("examStudent").addEventListener("change",updateExamOptions);$("examLevel").addEventListener("change",updateTests);fillStudents();
  let examDocs=[];
  if (isOwner()) {
    const snap=await getDocs(query(collection(db,"examAttempts"),orderBy("createdAt","desc"),limit(250)));
    examDocs=snap.docs;
  } else if (coachAssignments().length) {
    const snaps=await Promise.all(coachAssignments().map(key=>getDocs(query(collection(db,"examAttempts"),where("classKey","==",key)))));
    examDocs=snaps.flatMap(x=>x.docs);
  }
  const attempts=examDocs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(b.createdAt?.toMillis?.()||0)-(a.createdAt?.toMillis?.()||0)).slice(0,250);
  function paint(){const term=$("examSearch").value.toLowerCase().trim(),filter=$("examResultFilter").value;const clsF=$("examClassFilter").value;const list=attempts.filter(a=>(filter==="all"||a.result===filter)&&(clsF==="all"||`${a.batch}|${a.category}`===clsF)&&(`${a.studentName||""} ${a.studentCode||""}`).toLowerCase().includes(term));$("examRows").innerHTML=list.length?list.map(a=>`<tr><td>${a.createdAt?.toDate?a.createdAt.toDate().toLocaleDateString("en-IN"):"—"}</td><td>${esc(a.studentName)}<small class="muted">${esc(a.studentCode)}</small></td><td>${esc(a.batch)} · ${esc(a.category)}</td><td>${esc(a.level)}</td><td>${esc(a.testLabel||`Test ${a.testNumber}`)}</td><td>${statusMark(a.result)}</td><td>${prettyDate(a.retestDate)}</td><td>${esc(a.createdByName||"Staff")}</td></tr>`).join(""):'<tr><td colspan="8" class="empty-state">No matching exam attempts.</td></tr>';}
  ["examSearch","examResultFilter","examClassFilter"].forEach(id=>$(id).addEventListener("input",paint));paint();
  $("examForm").addEventListener("submit",async e=>{e.preventDefault();const form=new FormData(e.currentTarget);const student=students.find(s=>s.id===form.get("studentId"));if(!student) return toast("Select a student.",true);const result=String(form.get("result")),retestDate=String(form.get("retestDate")||"");if(result==="Fail"&&!retestDate)return toast("A retest date is required for a Fail.",true);const classKey=isCoach()?coachAssignments().find(k=>k.endsWith(`|${student.batch}|${student.category}`)):assignmentKey(dayForISO(todayISO()),student.batch,student.category);if(!classKey)return toast("You are not assigned to this student's class.",true);const ref=doc(collection(db,"examAttempts"));const batch=writeBatch(db);batch.set(ref,{studentId:student.id,studentCode:student.studentId||student.id,studentName:student.name,batch:student.batch,category:student.category,classKey,level:Number(form.get("level")),testNumber:Number(form.get("testNumber")),testLabel:`Level ${form.get("level")} · Test ${form.get("testNumber")}`,result,retestDate:result==="Fail"?retestDate:"",remarks:String(form.get("remarks")||"").trim(),...actor(),createdAt:serverTimestamp()});addAuditToBatch(batch,"EXAM_ATTEMPT_RECORDED","examAttempt",ref.id,{studentId:student.id,studentName:student.name,result,level:form.get("level"),testNumber:form.get("testNumber")});await batch.commit();toast("Examination attempt recorded. Previous results were kept.");await renderExams();});
  $("exportExamsBtn").addEventListener("click",()=>exportCSV("examinations.csv",attempts.map(a=>({date:a.createdAt?.toDate?a.createdAt.toDate().toISOString():"",student:a.studentName,studentCode:a.studentCode,batch:a.batch,category:a.category,level:a.level,test:a.testNumber,result:a.result,retestDate:a.retestDate,recordedBy:a.createdByName}))));
}

// --------------------------- Notifications centre ---------------------------
async function renderNotifications(){
  const items=[];const students=(await getStudents()).filter(s=>s.status==="Active");
  if(canOperateMoney()){
    const start=monthStartISO(),end=todayISO();const paySnap=await getDocs(query(collection(db,"payments"),where("date",">=",start),where("date","<=",end)));const pays=paySnap.docs.map(d=>d.data()).filter(p=>p.stream==="Coaching");
    students.forEach(st=>{const fee=getFeeInfo(st,pays);if(["Overdue","Due Today","Upcoming Due","Partially Paid"].includes(fee.status))items.push({type:"fee",priority:fee.status==="Overdue"?0:fee.status==="Due Today"?1:2,title:`${fee.status}: ${st.name}`,detail:`${st.studentId||st.id} · ${money(fee.balance)} estimated balance · due ${prettyDate(fee.dueDate)}`,date:fee.dueDate});});
  }
  if(isOwner()||isCoach()){
    const date=todayISO();let attDocs=[];if(isOwner()){const a=await getDocs(query(collection(db,"attendanceEntries"),where("date","==",date)));attDocs=a.docs;}else if(coachAssignments().length){const snaps=await Promise.all(coachAssignments().map(key=>getDocs(query(collection(db,"attendanceEntries"),where("date","==",date),where("classKey","==",key)))));attDocs=snaps.flatMap(x=>x.docs);}const staffSnap=isOwner()?await getDocs(collection(db,"users")):{docs:[]};
    const latest=new Map();attDocs.forEach(d=>{const x=d.data();const old=latest.get(x.studentId);const ts=x.createdAt?.toMillis?.()||0;if(!old||ts>old.ts)latest.set(x.studentId,{...x,ts});});
    const todayStudents=isCoach()?students.filter(st=>coachCanAccessClass(date,st.batch,st.category)):students;
    const classes=new Map();todayStudents.forEach(st=>{const key=`${st.batch} · ${st.category}`;const rec=classes.get(key)||{total:0,marked:0};rec.total++;if(latest.has(st.id))rec.marked++;classes.set(key,rec);});
    classes.forEach((v,k)=>{if(v.marked<v.total)items.push({type:"attendance",priority:2,title:`Attendance incomplete: ${k}`,detail:`${v.total-v.marked} of ${v.total} active students still pending for today.`,date});});
    if(isOwner()){staffSnap.docs.map(d=>({id:d.id,...d.data()})).filter(u=>u.active!==true||u.role==="pending"||u.status==="pending").forEach(u=>items.push({type:"staff",priority:1,title:`Staff approval: ${u.name||u.email}`,detail:`${u.email||u.id} is waiting for access approval.`,date:""}));}
  }
  if(canOperateCourts()){
    const dayN=await loadDayReservations(todayISO());const booked=COURTS.flatMap(c=>BOOKING_HOURS.filter(h=>dayN.lookup(c,h).kind!=="free"));if(booked.length)items.push({type:"court",priority:3,title:`${booked.length} court-hours booked today`,detail:"Review court occupancy and today's schedule.",date:todayISO()});
  }
  items.sort((a,b)=>a.priority-b.priority||String(a.date).localeCompare(String(b.date)));
  const count=items.length;const badge=$("notificationCount");if(badge){badge.textContent=count>99?"99+":count;badge.classList.toggle("hidden",!count);}
  viewRoot.innerHTML=`<div class="page-intro"><div><h3>Notifications</h3><p>Operational reminders based on current academy records.</p></div><span class="pill ${count?"gold":"green"}">${count} active alerts</span></div><div class="notification-list">${count?items.map(item=>`<div class="notification-card"><span class="notification-symbol ${item.type}">${NOTE_ICONS[item.type]||NOTE_ICONS.court}</span><div><strong>${esc(item.title)}</strong><p>${esc(item.detail)}</p></div><span class="pill">${esc(item.type)}</span></div>`).join(""):'<div class="panel empty-state">All clear. No current operational alerts.</div>'}</div><p class="section-note">Notifications are generated from existing CRM records when this page opens; this first version does not send push notifications, SMS or email.</p>`;
}

// --------------------------- Staff & roles ---------------------------
async function renderStaff() {
  if (!isOwner()) return toast("Owner access required.", true);
  const snap = await getDocs(collection(db,"users"));
  const users = snap.docs.map(s=>({id:s.id,...s.data()})).sort((a,b)=>String(a.name||"").localeCompare(String(b.name||"")));
  const pendingUsers = users.filter(u => u.active !== true || u.role === "pending" || u.status === "pending");
  const activeUsers = users.filter(u => u.active === true && ROLE_LABELS[u.role]);
  viewRoot.innerHTML = `
    <div class="page-intro"><div><h3>Staff & permissions</h3><p>Approve staff and assign coaches only to the classes they teach.</p></div><div class="toolbar"><button id="migrateClassKeysBtn" class="btn btn-quiet">Backfill class access metadata</button><button id="addStaffBtn" class="btn btn-primary">+ Add staff account</button></div></div>
    <div class="permission-note">Coach access is limited by weekday, batch and category in both the interface and Firestore rules. The migration button adds the classAccessKey field to older student documents so coach queries can safely find their assigned classes.</div>
    <div class="panel"><div class="panel-head"><h3>Awaiting approval <span class="pill ${pendingUsers.length ? "gold" : "green"}">${pendingUsers.length}</span></h3></div>
      ${pendingUsers.length ? `<div class="table-wrap"><table><thead><tr><th>Name</th><th>Email</th><th>Requested</th><th>Approve as</th></tr></thead><tbody>${pendingUsers.map(u=>`<tr><td><strong>${esc(u.name||"New account")}</strong></td><td>${esc(u.email||"")}</td><td>${u.createdAt?.toDate ? esc(u.createdAt.toDate().toLocaleString("en-IN")) : "—"}</td><td><div class="approval-actions"><button class="btn btn-small btn-primary" data-approve-user="${esc(u.id)}" data-approve-role="coach">Coach + assign classes</button><button class="btn btn-small btn-gold" data-approve-user="${esc(u.id)}" data-approve-role="reception">Reception</button></div></td></tr>`).join("")}</tbody></table></div>` : `<div class="empty-state">No pending signup requests.</div>`}
    </div>
    <div class="panel"><div class="panel-head"><h3>Active staff <span class="pill">${activeUsers.length}</span></h3></div><div class="table-wrap"><table><thead><tr><th>Staff member</th><th>Email</th><th>Role</th><th>Class assignments</th><th>Status</th></tr></thead><tbody>${activeUsers.map(u=>`<tr><td><strong>${esc(u.name||"Staff")}</strong></td><td>${esc(u.email||"")}</td><td><span class="pill ${u.role==="owner"?"gold":u.role==="coach"?"blue":"green"}">${esc(ROLE_LABELS[u.role]||u.role)}</span></td><td>${u.role==="coach"?`<span class="muted">${(u.classAssignmentKeys||[]).length} class sessions</span> <button class="btn btn-quiet btn-small" data-edit-classes="${esc(u.id)}">Edit schedule</button>`:"—"}</td><td><span class="pill green">Active</span></td></tr>`).join("") || `<tr><td colspan="5" class="empty-state">No active staff accounts.</td></tr>`}</tbody></table></div></div>`;
  $("addStaffBtn").addEventListener("click", showAddStaffDialog);
  $("migrateClassKeysBtn").addEventListener("click", migrateStudentClassKeys);
  viewRoot.querySelectorAll("[data-approve-user]").forEach(button => button.addEventListener("click", async () => {
    const uid=button.dataset.approveUser, role=button.dataset.approveRole;
    const pending=pendingUsers.find(u=>u.id===uid); if(!pending||!["coach","reception"].includes(role))return;
    if(role==="coach") return showCoachAssignmentDialog(pending.id,pending,true);
    if(!confirm(`Approve ${pending.name||pending.email} as Reception? This grants access to students, money, court bookings and memberships.`))return;
    button.disabled=true;
    try{
      const batch=writeBatch(db);
      batch.update(doc(db,"users",uid),{role,active:true,status:"active",classAssignmentKeys:[],studentAccessKeys:[],approvedAt:serverTimestamp(),approvedByUid:currentUser.uid,approvedByName:currentProfile.name,approvedByEmail:currentProfile.email});
      addAuditToBatch(batch,"STAFF_SIGNUP_APPROVED","user",uid,{name:pending.name,email:pending.email,role});
      await batch.commit();toast(`${pending.name||pending.email} approved as Reception.`);await renderStaff();
    }catch(error){showError(error,"Could not approve signup");button.disabled=false;}
  }));
  viewRoot.querySelectorAll("[data-edit-classes]").forEach(button=>button.addEventListener("click",()=>{const u=activeUsers.find(x=>x.id===button.dataset.editClasses);if(u)showCoachAssignmentDialog(u.id,u,false);}));
}
function showCoachAssignmentDialog(uid,user,isApproval){
  const existing=new Set(user.classAssignmentKeys||[]);
  const groups=DAY_OPTIONS.filter(day=>day!=="Sunday").map(day=>`<div class="assignment-day"><strong>${day}</strong><div class="assignment-options">${["Morning","Evening"].flatMap(batch=>["Beginner","Intermediate"].map(category=>{const key=assignmentKey(day,batch,category);return `<label class="assignment-check"><input type="checkbox" name="classAssignment" value="${esc(key)}" ${existing.has(key)?"checked":""}> ${batch} · ${category}</label>`;})).join("")}</div></div>`).join("");
  const html=`<p class="section-note">Assign only the exact weekly sessions this coach teaches. They will not be able to read student, attendance or examination records for unassigned classes.</p><div class="assignment-list">${groups}</div>`;
  openDialog(isApproval?`Approve ${user.name||user.email} as Coach`:`Edit ${user.name||user.email}'s classes`,html,isApproval?"Approve coach":"Save assignments",async form=>{
    const keys=form.getAll("classAssignment").map(String);
    if(!keys.length)throw new Error("Assign at least one weekday, batch and category.");
    const studentKeys=[...new Set(keys.map(k=>k.split("|").slice(1).join("|")))];
    const batch=writeBatch(db);
    batch.update(doc(db,"users",uid),{role:"coach",active:true,status:"active",classAssignmentKeys:keys,studentAccessKeys:studentKeys,approvedAt:serverTimestamp(),approvedByUid:currentUser.uid,approvedByName:currentProfile.name,approvedByEmail:currentProfile.email,updatedAt:serverTimestamp()});
    addAuditToBatch(batch,isApproval?"STAFF_SIGNUP_APPROVED":"COACH_ASSIGNMENTS_UPDATED","user",uid,{name:user.name,email:user.email,classAssignmentKeys:keys});
    await batch.commit();toast(isApproval?"Coach approved with class assignments.":"Coach schedule updated.");await renderStaff();
  });
}
async function migrateStudentClassKeys(){
  if(!isOwner())return;
  if(!confirm("Backfill classAccessKey on existing students and classKey on older attendance/exam history. This adds metadata only; it does not alter any marks or results."))return;
  try{
    const [studentSnap,attendanceSnap,examSnap]=await Promise.all([getDocs(collection(db,"students")),getDocs(collection(db,"attendanceEntries")),getDocs(collection(db,"examAttempts"))]);
    const jobs=[
      ...studentSnap.docs.filter(d=>!d.data().classAccessKey&&d.data().batch&&d.data().category).map(d=>({ref:d.ref,data:{classAccessKey:studentAccessKey(d.data().batch,d.data().category)}})),
      ...attendanceSnap.docs.filter(d=>!d.data().classKey&&d.data().date&&d.data().batch&&d.data().category).map(d=>({ref:d.ref,data:{classKey:assignmentKey(dayForISO(d.data().date),d.data().batch,d.data().category)}})),
      ...examSnap.docs.filter(d=>!d.data().classKey&&d.data().createdAt&&d.data().batch&&d.data().category).map(d=>({ref:d.ref,data:{classKey:assignmentKey(dayForISO((()=>{const dt=d.data().createdAt.toDate();return `${dt.getFullYear()}-${String(dt.getMonth()+1).padStart(2,"0")}-${String(dt.getDate()).padStart(2,"0")}`;})()),d.data().batch,d.data().category)}}))
    ];
    for(let i=0;i<jobs.length;i+=440){const batch=writeBatch(db);jobs.slice(i,i+440).forEach(job=>batch.update(job.ref,job.data));await batch.commit();}
    toast(`Updated ${jobs.length} class access/history records. Refresh staff to continue.`);
  }catch(error){showError(error,"Could not migrate class access keys");}
}
function showAddStaffDialog() {
  const html = `<div class="form-grid">
    <label class="field full-span">Full name<input name="name" required maxlength="80"></label>
    <label class="field full-span">Email<input name="email" type="email" required autocomplete="off"></label>
    <label class="field full-span">Temporary password<input name="password" type="password" minlength="8" required autocomplete="new-password"><small>Use a unique temporary password and share it privately. Staff should change it after first sign-in if you add a password-change flow.</small></label>
    <label class="field full-span">Role<select name="role"><option value="coach">Coach — students, attendance</option><option value="reception">Reception — students, money, bookings</option></select></label>
  </div>`;
  openDialog("Create staff account", html, "Create account", async (form) => {
    const name=String(form.get("name")).trim(), email=String(form.get("email")).trim().toLowerCase(), password=String(form.get("password")), role=String(form.get("role"));
    if (!name || !email || password.length < 8) throw new Error("Enter a name, valid email and password of at least 8 characters.");
    let secondaryApp;
    try {
      secondaryApp = initializeApp(firebaseConfig, `staff-provision-${Date.now()}`);
      const secondaryAuth = getAuth(secondaryApp);
      const credential = await createUserWithEmailAndPassword(secondaryAuth,email,password);
      await updateProfile(credential.user,{displayName:name});
      const batch = writeBatch(db);
      batch.set(doc(db,"users",credential.user.uid), { name,email,role,active:true,classAssignmentKeys:[],studentAccessKeys:[],createdAt:serverTimestamp(),createdByUid:currentUser.uid });
      addAuditToBatch(batch,"STAFF_ACCOUNT_CREATED","user",credential.user.uid,{name,email,role});
      await batch.commit();
      await signOut(secondaryAuth);
      toast(`${ROLE_LABELS[role]} account created.`);
      await navigate("staff");
    } catch (error) {
      throw new Error(`Account creation failed: ${error.message}. If an Auth account was created but its staff profile was not, remove that test account in Firebase Authentication and try again.`);
    } finally {
      if (secondaryApp) await deleteApp(secondaryApp).catch(()=>{});
    }
  });
}

// --------------------------- Memberships and recurring court holds ---------------------------
function addDaysISO(iso, amount) {
  const d = new Date(`${iso}T00:00:00`); d.setDate(d.getDate()+amount);
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
}
function datesForMembership(startDate, dayNumbers, horizonDays=180) {
  const out=[];
  for(let i=0;i<horizonDays;i++){
    const date=addDaysISO(startDate,i), weekday=new Date(`${date}T00:00:00`).getDay();
    if(dayNumbers.includes(weekday))out.push(date);
  }
  return out;
}
async function renderMemberships() {
  if(!canOperateMoney())return toast("No access to membership records.",true);
  const snap=await getDocs(query(collection(db,"memberships"),orderBy("createdAt","desc"),limit(250)));
  const memberships=snap.docs.map(d=>({id:d.id,...d.data()}));
  viewRoot.innerHTML=`<div class="page-intro"><div><h3>Memberships</h3><p>Recurring reserved court-hours. Active memberships appear in Court bookings on every matching day and block double-booking.</p></div><div class="toolbar">${isOwner()?'<button id="generateDemoDataBtn" class="btn btn-quiet">Generate test data</button>':''}<button id="addMembershipBtn" class="btn btn-primary">＋ New membership</button></div></div>
    <div class="permission-note">A membership is a standing rule with no end date: its court-hours show up in Court bookings on every matching day and cannot be booked hourly. Staff can release a single day from the Court bookings screen.</div>
    <div class="panel"><div class="panel-head"><h3>Membership register <span class="pill">${memberships.length}</span></h3><div class="filter-row"><input id="membershipSearch" placeholder="Search member or group"><select id="membershipStatus"><option value="all">All statuses</option><option>Active</option><option>Cancelled</option></select><select id="membershipSort"><option value="newest">Newest first</option><option value="name">Name A–Z</option><option value="court">Court</option></select></div></div><div class="table-wrap"><table><thead><tr><th>Member / group</th><th>Type</th><th>Court & slot</th><th>Days</th><th>People</th><th>Period fee</th><th>Status</th><th></th></tr></thead><tbody id="membershipRows"></tbody></table></div></div>`;
  function paint(){
    const term=$("membershipSearch").value.toLowerCase().trim(), st=$("membershipStatus").value, sort=$("membershipSort").value;
    const list=memberships.filter(m=>(st==="all"||m.status===st)&&`${m.name||""} ${m.groupName||""} ${m.memberNames||[]}`.toLowerCase().includes(term));
    list.sort((a,b)=>sort==="name"?String(a.name||a.groupName).localeCompare(String(b.name||b.groupName)):sort==="court"?Number(a.court)-Number(b.court):(b.createdAt?.toMillis?.()||0)-(a.createdAt?.toMillis?.()||0));
    $("membershipRows").innerHTML=list.length?list.map(m=>`<tr class="clickable-row" data-open-membership="${esc(m.id)}"><td><button type="button" class="text-button" data-open-membership="${esc(m.id)}"><strong>${esc(m.groupName||m.name)}</strong></button><small class="muted">${esc(m.type)} · ${esc((m.memberNames||[]).join(", "))}</small></td><td>${esc(m.type)}</td><td>Court ${m.court} · ${timeLabel(m.startHour)}–${timeLabel(m.endHour)}</td><td>${esc((m.days||[]).map(d=>DAY_OPTIONS.find(x=>x===d)||d).join(", "))}</td><td>${m.memberCount||1} / ${m.capacity||1}</td><td>${money(m.amount)}</td><td><span class="pill ${m.status==="Active"?"green":"red"}">${esc(m.status)}</span></td><td>${m.status==="Active"?`<button class="btn btn-quiet btn-small" data-cancel-membership="${esc(m.id)}">Cancel future holds</button>`:"—"}</td></tr>`).join(""):'<tr><td colspan="8" class="empty-state">No memberships match.</td></tr>';
    $("membershipRows").querySelectorAll("tr[data-open-membership]").forEach(row=>row.addEventListener("click",e=>{if(e.target.closest("[data-cancel-membership]"))return;renderMembershipProfile(row.dataset.openMembership);}));
    $("membershipRows").querySelectorAll("[data-cancel-membership]").forEach(b=>b.addEventListener("click",()=>cancelMembership(b.dataset.cancelMembership)));
  }
  ["membershipSearch","membershipStatus","membershipSort"].forEach(id=>$(id).addEventListener("input",paint)); paint();
  $("addMembershipBtn").addEventListener("click",showMembershipDialog);
  $("generateDemoDataBtn")?.addEventListener("click",generateDemoData);
}
function showEditMembershipDialog(m){
  const today=todayISO(), startLocked=!m.startDate||m.startDate<=today;
  const dayChecks=DAY_OPTIONS.map(day=>`<label class="day-check"><input type="checkbox" name="days" value="${day}" ${(m.days||[]).includes(day)?"checked":""}> ${day.slice(0,3)}</label>`).join("");
  const html=`<div class="form-grid">
    <label class="field full-span">${m.type==="Group"?"Group":"Member"} name<input name="name" required maxlength="100" value="${esc(m.name)}"></label>
    <label class="field">Court<select name="court">${COURTS.map(c=>`<option value="${c}" ${Number(m.court)===c?"selected":""}>Court ${c}</option>`).join("")}</select></label>
    <label class="field">Period fee (₹)<input name="amount" type="number" min="0" step="1" value="${Number(m.amount||0)}" required></label>
    <label class="field">From<input name="startHour" type="number" min="5" max="21" value="${m.startHour}" required></label>
    <label class="field">Until<input name="endHour" type="number" min="6" max="22" value="${m.endHour}" required></label>
    <label class="field full-span">Start date${startLocked?" (already started)":""}<input name="startDate" type="date" value="${esc(m.startDate||today)}" min="${today}" ${startLocked?"disabled":""}></label>
    <div class="field full-span"><span class="field-label">Recurring days</span><div class="day-checks">${dayChecks}</div></div>
  </div><p class="section-note">Changing the court, hours or days moves the reservation from today onward. Past sessions stay as they were. Any existing hourly booking or other membership in the way will stop the save. Payments are matched by name, so after a rename older payments keep the old name.</p>`;
  openDialog("Edit membership",html,"Save changes",async form=>{
    const name=String(form.get("name")).trim(), court=Number(form.get("court")), amount=Number(form.get("amount"));
    const startHour=Number(form.get("startHour")), endHour=Number(form.get("endHour"));
    const chosen=form.getAll("days").map(String), days=DAY_OPTIONS.filter(d=>chosen.includes(d)), dayNumbers=days.map(d=>WEEKDAYS.indexOf(d));
    const startDate=startLocked?m.startDate:String(form.get("startDate"));
    if(!name)throw new Error("Enter a name.");
    if(!days.length)throw new Error("Choose at least one recurring day.");
    if(!(amount>=0))throw new Error("Enter a valid fee.");
    if(startHour<5||endHour>22||endHour<=startHour)throw new Error("Choose a valid time between 5 AM and 10 PM.");
    if(!startLocked&&startDate<today)throw new Error("Start date cannot be in the past.");
    const sameDays=JSON.stringify([...dayNumbers].sort())===JSON.stringify([...membershipDayNumbers(m)].sort());
    const scheduleChanged=court!==Number(m.court)||startHour!==Number(m.startHour)||endHour!==Number(m.endHour)||startDate!==m.startDate||!sameDays;
    const patch={name,groupName:m.type==="Group"?name:"",amount,court,days,dayNumbers,startHour,endHour,startDate,updatedAt:serverTimestamp()};
    let released=0;
    if(scheduleChanged){
      const from=startDate>today?startDate:today;
      const [others,slotSnap]=await Promise.all([getActiveMemberships(),getDocs(query(collection(db,"courtSlots"),where("date",">=",from)))]);
      const clash=others.find(o=>o.id!==m.id&&Number(o.court)===court&&startHour<Number(o.endHour)&&endHour>Number(o.startHour)&&membershipDayNumbers(o).some(d=>dayNumbers.includes(d)));
      if(clash)throw new Error(`Court ${court} is already held by "${clash.name}" (${timeLabel(clash.startHour)}-${timeLabel(clash.endHour)} on overlapping days).`);
      const booking=slotSnap.docs.map(d=>d.data()).filter(x=>x.status==="booked"&&Number(x.court)===court&&x.startHour>=startHour&&x.startHour<endHour&&dayNumbers.includes(new Date(`${x.date}T00:00:00`).getDay())).sort((a,b)=>a.date.localeCompare(b.date))[0];
      if(booking)throw new Error(`Court ${court} at ${timeLabel(booking.startHour)} on ${prettyDate(booking.date)} is already booked by ${booking.customerName||"a customer"}. Cancel that booking first.`);
      const oldHolds=await getDocs(query(collection(db,"courtSlots"),where("membershipId","==",m.id)));
      const future=oldHolds.docs.filter(d=>d.data().status==="membership"&&d.data().date>=today);
      for(let i=0;i<future.length;i+=400){const b=writeBatch(db);future.slice(i,i+400).forEach(d=>b.update(d.ref,{status:"free",reservationStatus:"released",releasedAt:serverTimestamp(),releaseReason:"Membership schedule edited",releasedByUid:currentUser.uid}));await b.commit();}
      released=future.length;
      patch.effectiveFrom=from;
    }
    const batch=writeBatch(db);
    batch.update(doc(db,"memberships",m.id),patch);
    addAuditToBatch(batch,"MEMBERSHIP_EDITED","membership",m.id,{name,court,days,startHour,endHour,amount,startDate,scheduleChanged,releasedOldHolds:released});
    await batch.commit();
    toast(scheduleChanged?"Membership updated. The court reservation has moved.":"Membership updated.");
    await renderMembershipProfile(m.id);
  });
}
async function renderMembershipProfile(membershipId){
  try{
    const snap=await getDoc(doc(db,"memberships",membershipId));
    if(!snap.exists())return toast("Membership not found.",true);
    const m={id:snap.id,...snap.data()};
    const today=todayISO(), from=membershipFrom(m)>today?membershipFrom(m):today;
    const dayNums=membershipDayNumbers(m);
    const upcoming=m.status==="Active"?datesForMembership(from,dayNums,45).slice(0,12):[];
    const [slotSnap,paySnap]=await Promise.all([
      upcoming.length?getDocs(query(collection(db,"courtSlots"),where("date",">=",upcoming[0]),where("date","<=",upcoming.at(-1)))):Promise.resolve({docs:[]}),
      getDocs(query(collection(db,"payments"),where("customerName","==",m.name)))
    ]);
    const released=new Set(slotSnap.docs.map(d=>d.data()).filter(x=>x.skippedMembershipId===m.id&&Number(x.court)===Number(m.court)).map(x=>`${x.date}|${x.startHour}`));
    const hours=Array.from({length:Number(m.endHour)-Number(m.startHour)},(_,i)=>Number(m.startHour)+i);
    const payments=paySnap.docs.map(d=>d.data()).filter(x=>x.stream==="Membership").sort((a,b)=>String(b.date).localeCompare(String(a.date)));
    const totalPaid=payments.reduce((t,x)=>t+Number(x.amount||0),0);
    const people=(m.memberNames||[]).filter(Boolean);
    const count=m.memberCount||people.length||1, capacity=m.capacity||count;
    const dayRow=(date)=>{const off=hours.filter(h=>released.has(`${date}|${h}`)).length;const state=off===0?'<span class="pill blue">Reserved</span>':off===hours.length?'<span class="pill red">Released</span>':'<span class="pill gold">Partly released</span>';return `<tr><td>${new Date(`${date}T00:00:00`).toLocaleDateString("en-IN",{weekday:"long"})}</td><td>${prettyDate(date)}</td><td>${timeLabel(m.startHour)}–${timeLabel(m.endHour)}</td><td>Court ${m.court}</td><td>${state}</td></tr>`;};
    viewRoot.innerHTML=`<div class="page-intro"><div><button id="backMembershipsBtn" class="text-button">← Back to memberships</button><h3>${esc(m.name)}</h3><p>${esc(m.type||"Membership")} · Court ${esc(m.court)} · ${timeLabel(m.startHour)}–${timeLabel(m.endHour)}</p></div><div class="toolbar"><span class="pill ${m.status==="Active"?"green":"red"}">${esc(m.status)}</span>${m.status==="Active"?'<button id="editMembershipBtn" class="btn btn-primary btn-small">✎ Edit details</button><button id="endMembershipProfileBtn" class="btn btn-danger btn-small">End membership…</button>':''}</div></div>
      <div class="profile-grid">
        <div class="panel"><div class="panel-head"><h3>${m.type==="Group"?"Group":"Member"} details</h3></div><div class="panel-body profile-details">
          <div><small>Type</small><strong>${esc(m.type||"—")}</strong></div>
          <div><small>Court</small><strong>Court ${esc(m.court)}</strong></div>
          <div><small>Time</small><strong>${timeLabel(m.startHour)}–${timeLabel(m.endHour)}</strong></div>
          <div><small>Repeats</small><strong>${esc((m.days||[]).map(d=>d.slice(0,3)).join(", ")||"—")}</strong></div>
          <div><small>Started</small><strong>${prettyDate(m.startDate)}</strong></div>
          <div><small>Period fee</small><strong>${money(m.amount)}</strong></div>
          <div><small>People</small><strong>${count} of ${capacity} (${Math.max(0,capacity-count)} spots left)</strong></div>
          <div><small>Set up by</small><strong>${esc(m.createdByName||"—")}</strong></div>
          ${m.status!=="Active"?`<div class="full-span"><small>Cancelled</small><strong>${esc(m.cancelReason||"No reason recorded")}${m.cancelledAt?.toDate?` · ${m.cancelledAt.toDate().toLocaleDateString("en-IN")}`:""}</strong></div>`:""}
        </div></div>
        <div class="panel"><div class="panel-head"><h3>People in this ${m.type==="Group"?"group":"membership"}</h3><div class="toolbar"><span class="pill">${count} / ${capacity}</span>${m.status==="Active"&&m.type==="Group"?'<button id="editCapacityBtn" class="btn btn-quiet btn-small" type="button">Capacity</button>':''}</div></div><div class="panel-body">${people.length?people.map((n,i)=>`<div class="person person-row"><div class="person-dot">${esc(initials(n))}</div><div><strong>${esc(n)}</strong></div>${m.status==="Active"?`<button type="button" class="icon-btn person-edit" data-edit-person="${i}" aria-label="Rename ${esc(n)}" title="Rename">✎</button><button type="button" class="icon-btn person-remove" data-remove-person="${i}" aria-label="Remove ${esc(n)}" title="Remove">×</button>`:""}</div>`).join(""):'<p class="section-note">No individual names were saved for this membership.</p>'}${m.status==="Active"?(count>=capacity?`<p class="section-note">${m.type==="Single"?"A single membership holds one person.":"This group is full. Raise the capacity to add more people."}</p>`:'<form id="addPersonForm" class="add-person"><input id="addPersonName" maxlength="80" placeholder="Add a person to this group" autocomplete="off" required><button class="btn btn-primary btn-small" type="submit">Add</button></form>'):""}</div></div>
      </div>
      ${m.status==="Active"?`<div class="panel"><div class="panel-head"><h3>Upcoming sessions</h3><span class="pill">Next ${upcoming.length}</span></div><div class="table-wrap"><table><thead><tr><th>Day</th><th>Date</th><th>Time</th><th>Court</th><th>Status</th></tr></thead><tbody>${upcoming.map(dayRow).join("")||'<tr><td colspan="5" class="empty-state">No upcoming sessions.</td></tr>'}</tbody></table></div></div>`:""}
      <div class="panel"><div class="panel-head"><h3>Payments</h3><span class="pill green">${money(totalPaid)} received</span></div><div class="table-wrap"><table><thead><tr><th>Date</th><th>Amount</th><th>Mode</th><th>Reference</th></tr></thead><tbody>${payments.length?payments.map(x=>`<tr><td>${prettyDate(x.date)}</td><td>${money(x.amount)}</td><td>${esc(x.mode||"—")}</td><td>${esc(x.reference||"—")}</td></tr>`).join(""):'<tr><td colspan="4" class="empty-state">No membership payments recorded under this name.</td></tr>'}</tbody></table></div></div>`;
    $("backMembershipsBtn").addEventListener("click",()=>navigate("memberships"));
    $("endMembershipProfileBtn")?.addEventListener("click",()=>cancelMembership(m.id));
    const savePeople=async(names,newCapacity,action,details)=>{
      const batch=writeBatch(db);
      batch.update(doc(db,"memberships",m.id),{memberNames:names,memberCount:names.length,capacity:newCapacity,updatedAt:serverTimestamp()});
      addAuditToBatch(batch,action,"membership",m.id,details);
      await batch.commit();
      await renderMembershipProfile(m.id);
    };
    $("addPersonForm")?.addEventListener("submit",async e=>{
      e.preventDefault();
      try{
        const name=$("addPersonName").value.trim();
        if(!name)return;
        if(people.some(x=>x.toLowerCase()===name.toLowerCase()))throw new Error(`${name} is already in this ${m.type==="Group"?"group":"membership"}.`);
        if(people.length+1>capacity)throw new Error("This would go over the capacity. Raise the capacity first.");
        await savePeople([...people,name],capacity,"MEMBERSHIP_PERSON_ADDED",{name});
        toast(`${name} added.`);
      }catch(error){showError(error,"Could not add person");}
    });
    viewRoot.querySelectorAll("[data-remove-person]").forEach(btn=>btn.addEventListener("click",async()=>{
      try{
        const name=people[Number(btn.dataset.removePerson)];
        if(people.length<=1)throw new Error("A membership needs at least one person. End the membership instead.");
        if(!confirm(`Remove ${name} from ${m.name}?`))return;
        await savePeople(people.filter((_,i)=>i!==Number(btn.dataset.removePerson)),capacity,"MEMBERSHIP_PERSON_REMOVED",{name});
        toast(`${name} removed.`);
      }catch(error){showError(error,"Could not remove person");}
    }));
    $("editMembershipBtn")?.addEventListener("click",()=>showEditMembershipDialog(m));
    viewRoot.querySelectorAll("[data-edit-person]").forEach(btn=>btn.addEventListener("click",()=>{
      const idx=Number(btn.dataset.editPerson),oldName=people[idx];
      openDialog("Rename person",`<label class="field">Name<input name="name" maxlength="80" required value="${esc(oldName)}"></label>`,"Save name",async form=>{
        const name=String(form.get("name")).trim();
        if(!name)throw new Error("Enter a name.");
        if(people.some((x,i)=>i!==idx&&x.toLowerCase()===name.toLowerCase()))throw new Error(`${name} is already in this ${m.type==="Group"?"group":"membership"}.`);
        const names=people.map((x,i)=>i===idx?name:x);
        await savePeople(names,capacity,"MEMBERSHIP_PERSON_RENAMED",{from:oldName,to:name});
        toast("Name updated.");
      });
    }));
    $("editCapacityBtn")?.addEventListener("click",()=>{
      openDialog("Change group capacity",`<label class="field">Maximum people<input name="capacity" type="number" min="${Math.max(1,people.length)}" max="30" value="${capacity}" required></label><p class="section-note">Currently ${people.length} ${people.length===1?"person":"people"} in this group.</p>`,"Save capacity",async form=>{
        const cap=Number(form.get("capacity"));
        if(!Number.isFinite(cap)||cap<Math.max(1,people.length))throw new Error(`Capacity cannot be lower than the ${people.length} people already in the group.`);
        await savePeople(people,cap,"MEMBERSHIP_CAPACITY_CHANGED",{from:capacity,to:cap});
        toast("Capacity updated.");
      });
    });
  }catch(error){showError(error,"Could not open membership");}
}
function showMembershipDialog(){
  const dayChecks=DAY_OPTIONS.map(day=>`<label class="day-check"><input type="checkbox" name="days" value="${day}" ${["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"].includes(day)?"checked":""}> ${day.slice(0,3)}</label>`).join("");
  const html=`<div class="form-grid">
    <label class="field">Membership type<select name="type"><option value="Group">Group</option><option value="Single">Single</option></select></label>
    <label class="field">Court<select name="court">${COURTS.map(c=>`<option value="${c}">Court ${c}</option>`).join("")}</select></label>
    <label class="field full-span">Member / group name<input name="name" required maxlength="100" placeholder="e.g. Sharma Group"></label>
    <label class="field full-span">People in group (one name per line)<textarea name="memberNames" rows="3" placeholder="Ravi Sharma&#10;Aarav Sharma"></textarea></label>
    <label class="field">Capacity<input name="capacity" type="number" min="1" max="20" value="5" required></label>
    <label class="field">Period fee (₹)<input name="amount" type="number" min="0" step="1" value="5000" required></label>
    <label class="field">Start date<input name="startDate" type="date" value="${todayISO()}" required></label>
    <label class="field">From<input name="startHour" type="number" min="5" max="21" value="17" required></label>
    <label class="field">Until<input name="endHour" type="number" min="6" max="22" value="18" required></label>
    <div class="field full-span"><span class="field-label">Recurring days</span><div class="day-checks">${dayChecks}</div></div>
  </div><p class="section-note">This creates 180 days of recurring court holds. Every held court-hour is blocked from hourly booking. Existing conflicting reservations will stop the membership from being saved.</p>`;
  openDialog("Create recurring membership",html,"Create membership & reserve court",async form=>{
    const type=String(form.get("type")),court=Number(form.get("court")),name=String(form.get("name")).trim();
    const members=String(form.get("memberNames")||"").split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
    const capacity=Number(form.get("capacity")),amount=Number(form.get("amount")),startDate=String(form.get("startDate"));
    const startHour=Number(form.get("startHour")),endHour=Number(form.get("endHour"));
    const days= form.getAll("days").map(x=>String(x));
    const dayNumbers=days.map(d=>WEEKDAYS.indexOf(d));
    const count=type==="Single"?1:Math.max(members.length,1);
    if(!name||!startDate||!days.length)throw new Error("Enter a name, start date and at least one recurring day.");
    if(startDate<todayISO())throw new Error("Membership start date cannot be in the past.");
    if(startHour<5||endHour>22||endHour<=startHour)throw new Error("Choose a valid time between 5 AM and 10 PM.");
    if(count>capacity)throw new Error(`This membership has ${count} people but capacity is ${capacity}.`);
    if(type==="Single"&&members.length>1)throw new Error("Single membership can contain only one member name.");
    const dates=datesForMembership(startDate,dayNumbers,180);
    const holds=dates.flatMap(date=>Array.from({length:endHour-startHour},(_,i)=>({date,hour:startHour+i,id:slotDocumentId(date,court,startHour+i)})));
    if(!holds.length)throw new Error("No recurring dates fall in the selected horizon.");
    if(holds.length>440)throw new Error("This schedule creates too many court holds for one save. Shorten the daily duration or selected days.");
    const others=await getActiveMemberships();
    const clash=others.find(o=>Number(o.court)===court&&startHour<Number(o.endHour)&&endHour>Number(o.startHour)&&membershipDayNumbers(o).some(d=>dayNumbers.includes(d)));
    if(clash)throw new Error(`Court ${court} is already held by the membership "${clash.name}" (${timeLabel(clash.startHour)}-${timeLabel(clash.endHour)} on overlapping days).`);
    const memberRef=doc(collection(db,"memberships"));
    const holdRefs=holds.map(h=>doc(db,"courtSlots",h.id));
    const auditRef=doc(collection(db,"auditLogs"));
    await runTransaction(db,async tx=>{
      const snapshots=await Promise.all(holdRefs.map(ref=>tx.get(ref)));
      const conflict=snapshots.find(x=>x.exists()&&["booked","membership"].includes(x.data().status));
      if(conflict)throw new Error(`Court conflict: ${conflict.id} is already booked or held by another membership.`);
      tx.set(memberRef,{name,groupName:type==="Group"?name:"",type,court,days,dayNumbers,startDate,startHour,endHour,memberNames:members,memberCount:count,capacity,amount,status:"Active",holdWindowDays:180,holdWindowEnd:dates.at(-1),...actor(),createdAt:serverTimestamp()});
      holds.forEach((h,i)=>tx.set(holdRefs[i],{date:h.date,court,startHour:h.hour,status:"membership",membershipId:memberRef.id,membershipName:name,membershipGroupName:type==="Group"?name:"",memberCount:count,capacity,amount:0,paymentStatus:"Membership hold",reservationType:"recurringMembership",updatedAt:serverTimestamp(),...actor()}));
      tx.set(auditRef,{action:"MEMBERSHIP_CREATED",targetType:"membership",targetId:memberRef.id,details:{name,court,days,startHour,endHour,holdCount:holds.length},...auditActor(),createdAt:serverTimestamp()});
    });
    toast(`Membership created. ${holds.length} future court-hours reserved.`);
    await navigate("memberships");
  });
}
async function cancelMembership(membershipId, givenReason, stayOnCourts){
  const reason=givenReason??prompt("Reason for cancelling this membership and its future court holds:");
  if(!reason?.trim())return toast("Cancellation requires a reason.",true);
  try{
    const memberRef=doc(db,"memberships",membershipId),memberSnap=await getDoc(memberRef);
    if(!memberSnap.exists())throw new Error("Membership not found.");
    const snap=await getDocs(query(collection(db,"courtSlots"),where("membershipId","==",membershipId)));
    const future=snap.docs.filter(d=>d.data().date>=todayISO()&&d.data().status==="membership");
    const chunks=[];
    for(let i=0;i<future.length;i+=440)chunks.push(future.slice(i,i+440));
    for(const rows of chunks){const batch=writeBatch(db);rows.forEach(d=>batch.update(d.ref,{status:"free",reservationStatus:"released",releasedAt:serverTimestamp(),releaseReason:reason.trim(),releasedByUid:currentUser.uid}));await batch.commit();}
    const batch=writeBatch(db);
    batch.update(memberRef,{status:"Cancelled",cancelReason:reason.trim(),cancelledAt:serverTimestamp(),updatedAt:serverTimestamp()});
    addAuditToBatch(batch,"MEMBERSHIP_CANCELLED","membership",membershipId,{reason:reason.trim(),releasedFutureHolds:future.length});
    await batch.commit();toast("Membership cancelled. Past history was retained; future holds released.");if(stayOnCourts)await loadCourtGrid();else await navigate("memberships");
  }catch(error){showError(error,"Could not cancel membership");}
}

// --------------------------- Owner-only demo data generator ---------------------------
async function generateDemoData(){
  if(!isOwner())return toast("Owner access required.",true);
  if(!confirm("Generate 24 fictional students, attendance history, payments, about 60 hourly bookings (customers with phone numbers) and up to 9 recurring memberships (single and group)? No real records will be changed."))return;
  const runId=`DEMO-${Date.now().toString(36).toUpperCase()}`;
  const names=["Aarav Mehta","Vihaan Reddy","Aditya Rao","Arjun Sharma","Ishaan Gupta","Kabir Nair","Reyansh Kumar","Advait Iyer","Dhruv Patel","Ayaan Khan","Anaya Reddy","Aadhya Rao","Diya Sharma","Saanvi Gupta","Myra Nair","Ira Kumar","Sara Iyer","Kiara Patel","Rohan Das","Neil Joseph","Riya Menon","Dev Malhotra","Tara Kapoor","Kian Verma","Mira Bose","Vivaan Sen","Aarohi Jain","Krish Bhat"];
  const classes=[{batch:"Morning",category:"Beginner",fee:3000},{batch:"Morning",category:"Intermediate",fee:4500},{batch:"Evening",category:"Beginner",fee:3000},{batch:"Evening",category:"Intermediate",fee:4500}];
  const students=names.slice(0,24).map((name,i)=>{const cls=classes[Math.floor(Math.random()*classes.length)];return ({...cls,name,level:Math.random()<0.35?2:1,phone:`98${String(10000000+i*1937).slice(-8)}`,joiningDate:addDaysISO(todayISO(),-((i%18)+1)*15),status:"Active",studentId:`${runId}-S${String(i+1).padStart(3,"0")}`,id:`${runId}-S${String(i+1).padStart(3,"0")}`,classAccessKey:studentAccessKey(cls.batch,cls.category),remarks:"Fictional demo record",isDemo:true,demoRunId:runId});});
  const write=writeBatch(db);
  students.forEach(st=>{
    write.set(doc(db,"students",st.id),{studentId:st.studentId,name:st.name,phone:st.phone,batch:st.batch,category:st.category,classAccessKey:st.classAccessKey,level:st.level,joiningDate:st.joiningDate,status:st.status,remarks:st.remarks,isDemo:true,demoRunId:runId,...actor(),createdAt:serverTimestamp(),updatedAt:serverTimestamp()});
    write.set(doc(db,"studentFinancials",st.id),{monthlyFee:st.fee,registrationFee:500,studentId:st.studentId,isDemo:true,demoRunId:runId,createdByUid:currentUser.uid,updatedAt:serverTimestamp()});
  });
  // Three attendance sessions (including today), keyed to their actual weekdays.
  students.forEach((st,i)=>[0,7,14].forEach((daysAgo,j)=>{
    const date=addDaysISO(todayISO(),-daysAgo), key=assignmentKey(dayForISO(date),st.batch,st.category), ref=doc(collection(db,"attendanceEntries"));
    write.set(ref,{studentId:st.id,studentCode:st.studentId,studentName:st.name,date,batch:st.batch,category:st.category,classKey:key,status:["Present","Present","Absent","Leave"][((i+j*3)%4)],isCorrection:false,isDemo:true,demoRunId:runId,...actor(),createdAt:serverTimestamp()});
  }));
  students.slice(0,14).forEach((st,i)=>{
    const date=addDaysISO(todayISO(),-(i%12));const amount=st.fee;const ref=doc(collection(db,"payments"));
    write.set(ref,{customerName:st.name,studentCode:st.studentId,date,stream:"Coaching",kind:"payment",amount,mode:["UPI","Cash","Bank transfer"][i%3],reference:`${runId}-${i+1}`,remarks:"Fictional demo payment",isDemo:true,demoRunId:runId,...actor(),createdAt:serverTimestamp()});
  });
  await write.commit();
  // ---- Hourly bookings and recurring memberships (the part that needs lots of people) ----
  const HORIZON_DAYS=60, startDay=addDaysISO(todayISO(),1), endDay=addDaysISO(todayISO(),HORIZON_DAYS+1);
  const [rangeSnap,existingMemberships]=await Promise.all([
    getDocs(query(collection(db,"courtSlots"),where("date",">=",addDaysISO(todayISO(),-3)),where("date","<=",endDay))),
    getActiveMemberships()
  ]);
  const occupied=new Set(rangeSnap.docs.filter(d=>["booked","membership"].includes(d.data().status)).map(d=>d.id));
  const rules=[...existingMemberships];
  const isFree=(date,court,hour)=>!occupied.has(slotDocumentId(date,court,hour))&&!rules.some(m=>membershipCovers(m,date,court,hour));
  const ops=[]; const queue=fn=>ops.push(fn);
  const MEMBERSHIP_PLANS=[
    {name:"Ravi Kumar",type:"Single",hours:[17,18],days:[1,2,3,4,5,6],members:["Ravi Kumar"],capacity:1,amount:3000},
    {name:"Sharma Family Group",type:"Group",hours:[17,18],days:[1,2,3,4,5,6],members:["Suresh Sharma","Anita Sharma","Aarav Sharma","Diya Sharma"],capacity:6,amount:6500},
    {name:"Techies Badminton Club",type:"Group",hours:[19,21],days:[2,4,6],members:["Karthik Raman","Nikhil Joshi","Pooja Desai","Varun Sethi","Isha Chopra","Manoj Pillai"],capacity:8,amount:8000},
    {name:"Early Birds",type:"Group",hours:[6,7],days:[1,2,3,4,5],members:["Dr. Hegde","Lakshmi Rao","Farhan Ali","Gita Menon"],capacity:6,amount:5000},
    {name:"Meera Iyer",type:"Single",hours:[18,19],days:[1,3,5],members:["Meera Iyer"],capacity:1,amount:1800},
    {name:"Weekend Warriors",type:"Group",hours:[8,10],days:[0,6],members:["Arvind Nambiar","Sonal Bhatia","Rajeev Khanna","Tanvi Shah","Yash Oberoi"],capacity:8,amount:4500},
    {name:"Prakash Reddy",type:"Single",hours:[20,21],days:[0,1,2,3,4,5,6],members:["Prakash Reddy"],capacity:1,amount:3500},
    {name:"Lunch Hour Crew",type:"Group",hours:[12,13],days:[1,2,3,4,5],members:["Harsha Vardhan","Bhavna Rao","Imran Sheikh"],capacity:5,amount:3200},
    {name:"Neha Kapoor",type:"Single",hours:[16,17],days:[2,4],members:["Neha Kapoor"],capacity:1,amount:1500}
  ];
  const createdMemberships=[];
  MEMBERSHIP_PLANS.forEach((plan,pi)=>{
    const dates=datesForMembership(startDay,plan.days,HORIZON_DAYS);
    const hours=Array.from({length:plan.hours[1]-plan.hours[0]},(_,i)=>plan.hours[0]+i);
    const court=COURTS.find(c=>dates.every(d=>hours.every(h=>isFree(d,c,h))));
    if(!court)return;
    const ref=doc(collection(db,"memberships"));
    const record={name:plan.name,groupName:plan.type==="Group"?plan.name:"",type:plan.type,court,days:plan.days.map(n=>WEEKDAYS[n]),dayNumbers:plan.days,startDate:startDay,startHour:plan.hours[0],endHour:plan.hours[1],memberNames:plan.members,memberCount:plan.members.length,capacity:plan.capacity,amount:plan.amount,status:"Active",holdWindowDays:HORIZON_DAYS,holdWindowEnd:dates.at(-1),isDemo:true,demoRunId:runId};
    rules.push({...record,id:ref.id});
    createdMemberships.push({...record,id:ref.id});
    queue(b=>b.set(ref,{...record,...actor(),createdAt:serverTimestamp()}));
    dates.forEach(date=>hours.forEach(h=>{
      occupied.add(slotDocumentId(date,court,h));
      queue(b=>b.set(doc(db,"courtSlots",slotDocumentId(date,court,h)),{date,court,startHour:h,status:"membership",membershipId:ref.id,membershipName:plan.name,membershipGroupName:plan.type==="Group"?plan.name:"",memberCount:plan.members.length,capacity:plan.capacity,paymentStatus:"Membership hold",reservationType:"recurringMembership",isDemo:true,demoRunId:runId,updatedAt:serverTimestamp(),...actor()}));
    }));
    if(pi%3!==2)queue(b=>b.set(doc(collection(db,"payments")),{customerName:plan.name,date:todayISO(),stream:"Membership",kind:"payment",amount:plan.amount,mode:["UPI","Cash","Bank transfer"][pi%3],reference:`${runId}-MEMBERSHIP-${pi+1}`,remarks:"Fictional demo membership payment",isDemo:true,demoRunId:runId,...actor(),createdAt:serverTimestamp()}));
  });

  const CUSTOMERS=["Rahul Verma","Sneha Kulkarni","Amit Deshmukh","Priyanka Nair","Vikram Singh","Kavya Reddy","Rohit Bansal","Ananya Das","Siddharth Rao","Meghna Joshi","Gaurav Malhotra","Pallavi Iyer","Harish Babu","Nandini Sethi","Sandeep Kaur","Tejas Patil","Shruti Menon","Abhishek Tiwari","Divya Krishnan","Naveen Chandra","Rekha Pillai","Ashwin Kumar","Swati Agarwal","Jayant Mishra","Lavanya Murthy","Pranav Gokhale","Ritu Saxena","Faisal Khan","Bhargavi Rao","Mohit Arora","Sunita Yadav","Deepak Narayan","Ishita Banerjee","Kunal Mehra","Aparna Sundar","Yogesh Patel","Rashmi Hegde","Tarun Goel","Zoya Siddiqui","Chetan Bhat"];
  const REMARKS=["","","Bringing own shuttles","Birthday get-together","Office group, 4 players","Regular weekend player","Needs rackets on rent","Rescheduled from last week"];
  const candidates=[];
  for(let offset=-3;offset<=14;offset++){
    const date=addDaysISO(todayISO(),offset);
    for(const court of COURTS)for(const hour of BOOKING_HOURS)if(isFree(date,court,hour))candidates.push({date,court,hour});
  }
  candidates.sort(()=>Math.random()-.5);
  const picked=candidates.slice(0,60);
  let hourlyPaid=0;
  picked.forEach((slot,i)=>{
    const bookingRef=doc(collection(db,"courtBookings"));
    const amount=courtRate(slot.date,slot.hour),customerName=CUSTOMERS[i%CUSTOMERS.length],paid=i%3!==1,phone=`9${String(800000000+((i+3)*7919123)%199999999).slice(0,9)}`,remarks=REMARKS[i%REMARKS.length];
    if(paid)hourlyPaid++;
    queue(b=>b.set(bookingRef,{date:slot.date,court:slot.court,startHour:slot.hour,startTime:timeLabel(slot.hour),endTime:timeLabel(slot.hour+1),customerName,phone,amount,paymentStatus:paid?"Paid":"Unpaid",status:"Booked",remarks,isDemo:true,demoRunId:runId,...actor(),createdAt:serverTimestamp()}));
    queue(b=>b.set(doc(db,"courtSlots",slotDocumentId(slot.date,slot.court,slot.hour)),{date:slot.date,court:slot.court,startHour:slot.hour,status:"booked",activeBookingId:bookingRef.id,customerName,phone,amount,paymentStatus:paid?"Paid":"Unpaid",isDemo:true,demoRunId:runId,...actor(),createdAt:serverTimestamp()},{merge:true}));
    if(paid)queue(b=>b.set(doc(collection(db,"payments")),{customerName,date:slot.date,stream:"Hourly",kind:"payment",amount,mode:["UPI","Cash"][i%2],reference:`${runId}-COURT-${i+1}`,remarks:"Fictional demo court payment",bookingId:bookingRef.id,isDemo:true,demoRunId:runId,...actor(),createdAt:serverTimestamp()}));
  });
  const membershipPayments=createdMemberships.filter((_,i)=>i%3!==2).length;
  queue(b=>b.set(doc(db,"demoRuns",runId),{runId,students:students.length,attendanceEntries:students.length*3,payments:14+hourlyPaid+membershipPayments,hourlyBookings:picked.length,memberships:createdMemberships.length,createdByUid:currentUser.uid,createdByName:currentProfile.name,createdAt:serverTimestamp()}));
  queue(b=>addAuditToBatch(b,"DEMO_DATA_GENERATED","demoRun",runId,{students:students.length,hourlyBookings:picked.length,memberships:createdMemberships.length}));
  for(let i=0;i<ops.length;i+=400){const chunk=writeBatch(db);ops.slice(i,i+400).forEach(fn=>fn(chunk));await chunk.commit();}
  globalSearchCache=null;
  toast(`Demo set ${runId} created: 24 students, ${picked.length} hourly bookings and ${createdMemberships.length} memberships.`);
  await navigate("dashboard");
}

// --------------------------- Owner activity log ---------------------------
async function renderActivity() {
  if (!isOwner()) return toast("Owner access required.", true);
  const snap = await getDocs(query(collection(db,"auditLogs"),orderBy("createdAt","desc"),limit(150)));
  const logs = snap.docs.map(s=>({id:s.id,...s.data()}));
  viewRoot.innerHTML = `<div class="page-intro"><div><h3>Activity log</h3><p>Recent changes recorded by staff accounts. Entries are append-only in this app.</p></div><span class="pill">Latest ${logs.length}</span></div>
    <div class="panel"><div class="panel-head"><h3>Staff activity</h3></div><div class="panel-body">${logs.length ? logs.map(d=>`<div class="activity-line"><div class="activity-dot"></div><div><strong>${esc(d.action)} · ${esc(d.targetType)} <span class="muted">${esc(d.targetId)}</span></strong><small>${esc(d.actorName)} (${esc(d.actorEmail)}) · ${d.createdAt?.toDate?d.createdAt.toDate().toLocaleString("en-IN"):"Just now"}</small><small>${esc(JSON.stringify(d.details||{}))}</small></div></div>`).join("") : '<div class="empty-state">No activity recorded yet.</div>'}</div></div>`;
}

// --------------------------- Initial config validation ---------------------------
const requiredConfigKeys = ["apiKey","authDomain","projectId","appId"];
const missingConfig = requiredConfigKeys.filter(k => !firebaseConfig[k] || String(firebaseConfig[k]).startsWith("PASTE_"));
if (missingConfig.length) {
  loginError.textContent = `First configure firebase-config.js. Missing: ${missingConfig.join(", ")}.`;
}
