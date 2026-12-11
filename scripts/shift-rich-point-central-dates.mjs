// shift-rich-point-central-dates.mjs — เลื่อน "วันนัดดำเนินการ" ของใบงาน Rich Point ส่วนกลาง ทั้งหมด
// -----------------------------------------------------------------------------
// บริบท (user-confirmed): ยึดใบงาน ANCHOR (AS_RPW-2026-WOA-0045 / Rich Point 32 ส่วนกลาง)
// ให้วันนัดเลื่อนไปเป็น 2027-01-04 แล้วคำนวณ delta (= +21 วัน) เอาไป "ออฟเซ็ต" วันนัดของ
// ใบงาน Rich Point ส่วนกลาง ทุกใบเท่าๆ กัน (เลื่อนทั้งก้อน รักษาระยะห่างเดิม).
//
// แก้แค่ "วันนัด" (anchor ของ SLA): wo.appointmentDate + task.startDate ของแต่ละ subtask.
// กำหนดส่งมอบ (ลูกค้า) เป็นค่าคำนวณ (วันนัด@08:00 + SLA hours) → เลื่อนตามเอง ไม่ต้องแตะ.
// ไม่แตะ reportDate (วันที่แจ้งซ่อม) / startDate (วันเริ่มจริง) / progress / สถานะ.
//
// ⚠️ เขียน PRODUCTION Firestore. ค่าเริ่มต้น = DRY-RUN (พิมพ์อย่างเดียว ไม่เขียน).
//   ดูก่อน:   node scripts/shift-rich-point-central-dates.mjs
//   เขียนจริง: node scripts/shift-rich-point-central-dates.mjs --confirm
// สำรองค่าเดิมเป็นไฟล์ JSON ใน scratch/ ก่อนเขียนทุกครั้ง (กู้คืนด้วยมือได้).

import { initializeApp } from "firebase/app";
import { getFirestore, collection, getDocs, doc, updateDoc } from "firebase/firestore";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ANCHOR_ID = "AS_RPW-2026-WOA-0045";
const ANCHOR_NEW_DATE = "2027-01-04"; // วันนัดใหม่ของ anchor
const CONFIRM = process.argv.includes("--confirm");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.resolve(__dirname, "../.env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf-8").split("\n")) {
    const [k, ...v] = line.split("=");
    if (k && v.length) process.env[k.trim()] = v.join("=").trim();
  }
}
const app = initializeApp({
  apiKey: process.env.VITE_FIREBASE_API_KEY,
  authDomain: process.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: process.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.VITE_FIREBASE_APP_ID,
});
const db = getFirestore(app);

const SLA_HOURS = { Immediately: 4, "24h": 24, "1-3d": 72, "3-7d": 168, "7-14d": 336, "14-30d": 720, "30-60d": 1440, "60d+": 2880 };
const HOUR = 3600_000, DAY = 86_400_000;

const dateOnly = (s) => (s ? String(s).split("T")[0] : null);
// บวกวันแบบ calendar (ยึดเที่ยง UTC กัน rollover) คืน "YYYY-MM-DD"
const addDays = (ymd, n) => {
  const [y, m, d] = ymd.split("-").map(Number);
  const t = Date.UTC(y, m - 1, d, 12, 0, 0) + n * DAY;
  const dt = new Date(t);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
};
const diffDays = (fromYmd, toYmd) => {
  const [y1, m1, d1] = fromYmd.split("-").map(Number);
  const [y2, m2, d2] = toYmd.split("-").map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / DAY);
};
const deliveryStr = (ymd, slaCat) => {
  if (!ymd || !slaCat || !(slaCat in SLA_HOURS)) return "-";
  const base = new Date(`${ymd}T08:00:00+07:00`).getTime();
  const dl = new Date(base + SLA_HOURS[slaCat] * HOUR);
  return dl.toLocaleDateString("th-TH", { timeZone: "Asia/Bangkok", day: "2-digit", month: "2-digit", year: "numeric" });
};

async function main() {
  const snap = await getDocs(collection(db, "workOrders"));
  const matches = [];
  for (const woDoc of snap.docs) {
    const wo = woDoc.data();
    const blob = `${wo.locationName || ""} ${wo.location || ""} ${wo.projectName || ""}`;
    if (blob.includes("Rich Point") && blob.includes("ส่วนกลาง")) matches.push({ id: woDoc.id, data: wo });
  }

  const anchor = matches.find((m) => m.id === ANCHOR_ID);
  if (!anchor) { console.log(`❌ ไม่พบ anchor ${ANCHOR_ID}`); process.exit(1); }
  const anchorOld = dateOnly(anchor.data.appointmentDate);
  if (!anchorOld) { console.log(`❌ anchor ไม่มี appointmentDate`); process.exit(1); }
  const DELTA = diffDays(anchorOld, ANCHOR_NEW_DATE);

  console.log(`\n=== SHIFT Rich Point ส่วนกลาง วันนัด  ${CONFIRM ? "[WRITE]" : "[DRY-RUN]"} ===`);
  console.log(`anchor ${ANCHOR_ID}: ${anchorOld} → ${ANCHOR_NEW_DATE}  (delta = +${DELTA} วัน)`);
  console.log(`ใบงานที่เข้าข่าย: ${matches.length} ใบ\n`);

  matches.sort((a, b) => String(a.data.appointmentDate || "").localeCompare(String(b.data.appointmentDate || "")));

  const backup = { capturedAt: new Date().toISOString(), anchor: { id: ANCHOR_ID, old: anchorOld, new: ANCHOR_NEW_DATE, deltaDays: DELTA }, nodes: [] };
  const writes = [];

  for (const { id, data: wo } of matches) {
    const oldApp = dateOnly(wo.appointmentDate);
    const newApp = oldApp ? addDays(oldApp, DELTA) : null;

    // WO-level appointmentDate
    if (oldApp && newApp) {
      backup.nodes.push({ kind: "wo", path: `workOrders/${id}`, field: "appointmentDate", before: wo.appointmentDate });
      writes.push({ ref: doc(db, "workOrders", id), data: { appointmentDate: newApp }, label: `${id} wo.appointmentDate ${oldApp}→${newApp}` });
    }

    // tasks (subcollection) startDate
    const taskReport = [];
    const catsSnap = await getDocs(collection(db, "workOrders", id, "categories"));
    for (const catDoc of catsSnap.docs) {
      const tSnap = await getDocs(collection(catDoc.ref, "tasks"));
      for (const tDoc of tSnap.docs) {
        const t = tDoc.data();
        const oldS = dateOnly(t.startDate);
        const newS = oldS ? addDays(oldS, DELTA) : null;
        if (oldS && newS) {
          backup.nodes.push({ kind: "task", path: tDoc.ref.path, field: "startDate", before: t.startDate });
          writes.push({ ref: tDoc.ref, data: { startDate: newS }, label: `${id} task ${tDoc.id} startDate ${oldS}→${newS}` });
        }
        taskReport.push({ sla: t.slaCategory, oldS, newS });
      }
    }

    // report line (use first task's sla for delivery preview)
    const sla = taskReport[0]?.sla;
    const oldDl = deliveryStr(oldApp, sla);
    const newDl = deliveryStr(newApp, sla);
    console.log(`${id}  ${(wo.locationName || "").padEnd(22)}  วันนัด ${oldApp} → ${newApp}   | ส่งมอบ ${oldDl} → ${newDl}${sla ? "" : "  (ไม่มี SLA)"}`);
  }

  console.log(`\nรวม field ที่จะเขียน: ${writes.length} (wo.appointmentDate + task.startDate)\n`);

  if (!CONFIRM) {
    console.log("DRY-RUN — ยังไม่เขียนอะไร. ใส่ --confirm เพื่อเขียนจริง.");
    process.exit(0);
  }

  // backup first
  const scratchDir = path.resolve(__dirname, "../scratch");
  if (!fs.existsSync(scratchDir)) fs.mkdirSync(scratchDir, { recursive: true });
  const backupPath = path.join(scratchDir, `shift-rich-point-central-${Date.now()}.json`);
  fs.writeFileSync(backupPath, JSON.stringify(backup, null, 2), "utf-8");
  console.log(`💾 backup → ${backupPath}`);

  let ok = 0;
  for (const w of writes) {
    await updateDoc(w.ref, w.data);
    ok++;
    console.log(`  ✓ ${w.label}`);
  }
  console.log(`\n✅ เขียนเสร็จ ${ok}/${writes.length} field`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
