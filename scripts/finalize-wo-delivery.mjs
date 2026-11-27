// finalize-wo-delivery.mjs — ปิดใบงานที่ "เสร็จจริง 100% แล้ว" ให้เป็น "รับมอบเรียบร้อย"
// -----------------------------------------------------------------------------
// บริบท (AS_RPW-2026-WOA-0007, user-confirmed 2026-11-27): งานเสร็จจริงที่ 100% แต่ใบรายงาน
// 100% ล่าสุดถูกบันทึกเป็น "แบบร่าง" (status:'draft') ทำให้ค่า confirmed/ring เด้งกลับ 75%
// ขณะที่ flat fields + QR ถูกดันเข้าสถานะรอส่งมอบไปแล้ว (draft-poisoning cascade เดิม).
//
// สคริปต์นี้ทำ FORWARD-CLOSE = ยกใบรายงาน 100% ที่เป็นแบบร่างขึ้นเป็นของจริง แล้วปิดใบงาน
// ให้เป็น Complete (รับมอบ) โดยเลียนแบบ path "ลูกค้าอนุมัติ" (branch approved ใน
// WorkOrderContext.submitCustomerInspection ~:1739-1898). เป็นการปิดโดยแอดมิน/เจ้าของงาน
// (ลูกค้าไม่ได้สแกน QR ตรวจจริง) — ตัดสินใจโดยผู้ใช้.
//
// ⚠️ เขียน PRODUCTION Firestore. ค่าเริ่มต้น = DRY-RUN (พิมพ์อย่างเดียว ไม่เขียน).
//   ดูก่อน:   node scripts/finalize-wo-delivery.mjs
//   เขียนจริง: node scripts/finalize-wo-delivery.mjs --confirm
// สำรองสถานะเดิมเป็นไฟล์ JSON ก่อนเขียนทุกครั้ง (กู้คืนด้วยมือได้).

import { initializeApp } from "firebase/app";
import { getFirestore, collection, getDocs, doc, getDoc, updateDoc, setDoc, serverTimestamp, deleteField } from "firebase/firestore";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const TARGET_ID = "AS_RPW-2026-WOA-0007";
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
const nowISO = new Date().toISOString();
const log = (...a) => console.log(...a);

async function main() {
  log(`\n=== FINALIZE ${TARGET_ID} → รับมอบ (Complete @100%) ${CONFIRM ? "[WRITE]" : "[DRY-RUN]"} ===`);
  const woRef = doc(db, "workOrders", TARGET_ID);
  const woSnap = await getDoc(woRef);
  if (!woSnap.exists()) { log("❌ ไม่พบใบงาน"); process.exit(1); }
  const wo = woSnap.data();

  // --- collect current state + plan writes ---
  const backup = { capturedAt: nowISO, workOrder: { path: woRef.path, before: wo }, nodes: [] };
  const writes = []; // { ref, data, label }

  const catsSnap = await getDocs(collection(db, "workOrders", TARGET_ID, "categories"));
  for (const catDoc of catsSnap.docs) {
    const tSnap = await getDocs(collection(catDoc.ref, "tasks"));
    for (const tDoc of tSnap.docs) {
      const t = tDoc.data();
      backup.nodes.push({ kind: "task", path: tDoc.ref.path, before: t });
      writes.push({ ref: tDoc.ref, label: `TASK ${tDoc.id} → Complete`, data: {
        status: "Complete", dailyProgress: 100, progressStatus: "submitted",
        customerApprovedAt: nowISO, updatedAt: nowISO,
        ...(t.completedAt ? {} : { completedAt: nowISO }),
      }});

      const subSnap = await getDocs(collection(tDoc.ref, "subtasks"));
      for (const sDoc of subSnap.docs) {
        const s = sDoc.data();
        backup.nodes.push({ kind: "subtask", path: sDoc.ref.path, before: s });
        writes.push({ ref: sDoc.ref, label: `SUBTASK ${sDoc.id} → Complete`, merge: true, data: {
          status: "Complete", dailyProgress: 100, progressStatus: "submitted",
          customerApprovedAt: nowISO,
          ...(s.completedAt ? {} : { completedAt: nowISO }),
        }});

        const revSnap = await getDocs(collection(sDoc.ref, "revisions"));
        for (const rDoc of revSnap.docs) {
          const r = rDoc.data();
          // close the active revision as approved
          if ((r.status || "active") === "active") {
            backup.nodes.push({ kind: "revision", path: rDoc.ref.path, before: { status: r.status } });
            writes.push({ ref: rDoc.ref, label: `REV ${rDoc.id} → closed_approved`, merge: true, data: {
              status: "closed_approved", approvedAt: nowISO, projectId: r.projectId || t.projectId || "",
            }});
          }
          // promote the completion draft report (100% saved as draft) → real submitted report
          const repsSnap = await getDocs(collection(rDoc.ref, "dailyReports"));
          for (const repDoc of repsSnap.docs) {
            const rep = repDoc.data();
            if (rep?.status === "draft" && Number(rep?.progress) === 100) {
              backup.nodes.push({ kind: "dailyReport", path: repDoc.ref.path, before: { status: rep.status, progress: rep.progress } });
              writes.push({ ref: repDoc.ref, label: `REPORT ${repDoc.id} (${rep.progress}%) draft→submitted`, merge: true, data: {
                status: "submitted", promotedAt: nowISO,
              }});
            }
          }
        }
      }
    }
  }

  // WO root → Complete / received. NOTE: updateDoc (not setDoc+merge) so the dotted key
  // "inspectionTimeline.inspectionSubmittedAt" is treated as a NESTED path, not a literal
  // field name with a dot. The WO doc always exists here, so updateDoc is safe.
  writes.push({ ref: woRef, label: `WO ${TARGET_ID} → Complete (รับมอบ)`, data: {
    status: "Complete",
    completedAt: nowISO,
    "inspectionTimeline.inspectionSubmittedAt": nowISO,
    lastUpdate: nowISO,
    evalLocked: false,
    evalLockedBy: "",
  }});

  log(`\nจะเขียน ${writes.length} จุด:`);
  writes.forEach((w) => log("  •", w.label, "→", JSON.stringify(w.data)));

  if (!CONFIRM) {
    log("\n(DRY-RUN) ยังไม่เขียนอะไร. รันซ้ำด้วย --confirm เพื่อเขียนจริง.");
    process.exit(0);
  }

  // backup to local JSON (manual restore if needed)
  const bakPath = path.resolve(__dirname, `../scratch/finalize-${TARGET_ID}-${Date.now()}.json`);
  fs.mkdirSync(path.dirname(bakPath), { recursive: true });
  fs.writeFileSync(bakPath, JSON.stringify(backup, null, 2), "utf-8");
  log(`\n💾 สำรองสถานะเดิม → ${bakPath}`);

  for (const w of writes) {
    if (w.merge) await setDoc(w.ref, w.data, { merge: true });
    else await updateDoc(w.ref, w.data);
    log("  ✅", w.label);
  }
  log("\n✨ ปิดใบงานเป็นรับมอบเรียบร้อย (Complete @100%)");
  process.exit(0);
}
main().catch((e) => { console.error("❌", e); process.exit(1); });
