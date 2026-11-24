# แผน Build — ช่องทางขาเข้าจากลูกค้า (Customer Intake Channel)

> รูปแบบขาเข้าใหม่ — ลูกค้าเปิดเคสเอง → ถังคำร้องแยก → โฟร์แมนคัดกรอง (รีเจค / ต่อยอด / ผสาน) → ลูกค้าติดตามเคสได้
> คอนเซปล็อกแล้ว · เอกสารนี้ = แผนลงมือ อิงโค้ดจริง (ยังไม่เขียนโค้ด)
> อัปเดต: 2026-11-24

---

## 0. สรุปสถาปัตยกรรม (ตัดสินใจแล้ว)

| เรื่อง | ตัดสินใจ | เหตุผล / อิงของจริง |
|---|---|---|
| ลูกค้าเข้าระบบยังไง | **บัญชี login จริง** (role ใหม่ `Customer`) ไม่ใช่ลิงก์ token | โน้ตสั่ง "ผูกยูสกับโครงการ" + แอดมินเปิดยูสให้ — login ใช้ collection `users` เดิมได้เลย ([AuthContext.tsx:97](src/context/AuthContext.tsx)) |
| เปิดยูสลูกค้ายังไง | **ลูปเดิม** — หน้า Master Data แท็บ Staff | [AdminMasterData.tsx:159](src/pages/AdminMasterData.tsx) + [MasterDataModal.tsx:276](src/components/MasterDataModal.tsx) มี select role + checkbox โครงการอยู่แล้ว |
| ถังคำร้อง | **collection ใหม่ `customerCases`** แยกจาก `workOrders` | "ขอไม่บัค" — ไม่ปนกับ draft โฟร์แมน, ไม่ไปแตะ logic ใบงานเดิม |
| ฟอร์มเปิดเคส | ก็อปโครง `ForemanReportModal` แบบตัดเหลือ **บังคับแค่ชื่อเคส** | [ForemanReportModal.tsx](src/components/ForemanReportModal.tsx) |
| ผสานกับใบงานเสร็จแล้ว | **read-only แนบอ้างอิง** (option ก) — ไม่ reopen WO | สอดคล้อง [[draft-progress-invariant]] — ห้ามแตะใบงานที่ปิดแล้ว |
| หน้าลูกค้า | portal แยก (route tree ของตัวเอง นอก MainLayout) | กันลูกค้า URL-hop เข้าหน้าโฟร์แมน/แอดมิน (ดูความเสี่ยง R2) |

---

## 1. ⚠️ ความเสี่ยงวิกฤต (อ่านก่อนเริ่ม)

**R1 — resolveUserRole จะปล่อยลูกค้าเป็นโฟร์แมน (security hole)**
[AuthContext.tsx:12-20](src/context/AuthContext.tsx) — ถ้า role ไม่ตรง 4 ตัวเดิม จะ `return 'Foreman'` เป็น fallback
→ ถ้าเพิ่มยูส `role:'Customer'` **แต่ลืมแก้ฟังก์ชันนี้ ลูกค้าจะ login เข้ามาได้สิทธิ์โฟร์แมนเต็ม** เห็นใบงานทุกใบ
→ **Phase 1 ต้องแก้จุดนี้เป็นอันดับแรก และห้ามปล่อยให้ fallback เป็นสิทธิ์ทำงาน** (ลูกค้าที่ resolve ไม่ได้ควรตกเป็น Customer หรือถูกปฏิเสธ ไม่ใช่ Foreman)

**R2 — route ไม่ได้ guard รายสิทธิ์**
[App.tsx:32-42](src/App.tsx) ทุกหน้าอยู่ใต้ `MainLayout` ที่เช็คแค่ "login แล้วหรือยัง" ([MainLayout.tsx:23](src/layouts/MainLayout.tsx)) — Sidebar ซ่อนเมนูตาม role ([Sidebar.tsx:72](src/components/Sidebar.tsx)) แต่ **พิมพ์ URL ตรงเข้าได้** เช่น `/admin`
→ ลูกค้าเป็นยูส login จริง จะ URL-hop เข้าหน้าภายในได้ → **ต้องมี portal แยก route tree** (เหมือน `/handover`, `/owner-review` ที่อยู่นอก MainLayout — [App.tsx:29-30](src/App.tsx)) หรือเพิ่ม guard รายหน้า

**R3 — userSync ยิงลูกค้าไปฐาน Labor**
[AdminMasterData.tsx:202](src/pages/AdminMasterData.tsx) ตอนสร้าง Staff จะ POST ไป Cloud Function `userSync` ซิงค์เข้าฐานแรงงาน + map `roleId: role==='Admin' ? 'AM' : 'FM'` ([:182](src/pages/AdminMasterData.tsx))
→ ลูกค้าจะกลายเป็น "FM" ในฐานแรงงาน → **ต้อง skip sync + ไม่ map roleId ให้ลูกค้า**

**R4 — ผสานต้องไม่ mutate ใบงานเดิม**
ดึงหลักฐานจาก WO ที่ปิดแล้วต้องใช้ `confirmedProgress(task)` ([jobSla.ts](src/utils/jobSla.ts)) อ่านอย่างเดียว ห้ามเขียนกลับ WO/task/subtask — ตาม [[draft-progress-invariant]]

---

## 2. Data model ที่เพิ่ม

**ยูสลูกค้า** (doc ใน `users` เดิม): เพิ่ม
- `role: 'Customer'`
- `projectLocationIds: [โครงการเดียว]` (reuse field เดิม)
- `responsibleForemanIds: string[]` (ฟิลด์ใหม่) — **ดีฟอลต์ auto ติดโฟร์แมนที่รับผิดชอบโครงการนั้นมาให้อัตโนมัติ** + แอดมินเพิ่ม "โฟร์แมนซัพพอร์ต" คนอื่นได้เป็นออปชั่น (multi-select, เอาออกได้)
- `systemCode: 'AS-CUST'` (แยกจาก staff, กัน sync)

**collection ใหม่ `customerCases/{caseId}`**
```
caseName         string   // บังคับ (ชื่อเคส)
details          string?  // ไม่บังคับ
projectCode      string   // จากยูสลูกค้า
customerId       string   // ยูสที่เปิด
responsibleForemanIds string[]  // auto จากโครงการ + ซัพพอร์ตเพิ่ม
status           'open' | 'claimed' | 'rejected' | 'escalated' | 'merged' | 'closed'
claimedByForemanId string?
linkedWorkOrderId  string?  // ต่อยอด / ผสาน ชี้ไปใบงาน
rejectReason     { code, foremanText, customerText }?
evidenceSnapshot { progress, photos[], handoverAt }?  // ผสาน read-only
messages         [{ by:'customer'|'foreman', text, at }]  // thread ติดตาม
createdAt / updatedAt
```

**preset เหตุผลรีเจค** (ไฟล์ค่าคงที่ใหม่ `src/constants/rejectReasons.ts`) — 4-5 ข้อ แต่ละข้อ 2 เวอร์ชัน (โฟร์แมนตรงๆ / ลูกค้านุ่มนวล)

---

## 3. แผนไล่เฟส

แต่ละเฟสจบแล้ว **demo ได้เอง** และ build ผ่าน (`npx tsc -b` = exit 0)

### Phase 1 — รากฐาน role Customer + เปิดบัญชี 🔐
**เป้า:** แอดมินเปิดยูสลูกค้า (ผูกโครงการ + โฟร์แมน) ได้ · ลูกค้า login เข้ามาเจอ portal เปล่า · เข้าหน้าภายในไม่ได้

| ทำ | ไฟล์ | reuse / ใหม่ |
|---|---|---|
| เพิ่ม `'Customer'` เข้า `UserRole` | [types/index.ts:1](src/types/index.ts) | ใหม่ (1 บรรทัด) |
| แก้ `resolveUserRole` รับ Customer + เลิก fallback เป็น Foreman (R1) | [AuthContext.tsx:12](src/context/AuthContext.tsx) | แก้ |
| เพิ่ม option Customer ใน select + พอเลือกโครงการ → **auto-fill โฟร์แมนรับผิดชอบ** + ช่องเพิ่ม "โฟร์แมนซัพพอร์ต" (ออปชั่น) | [MasterDataModal.tsx:280](src/components/MasterDataModal.tsx) | reuse UI เดิม + ช่องใหม่ |
| save: skip userSync + ไม่ map roleId ให้ลูกค้า (R3) + เก็บ responsibleForemanIds (auto+ซัพพอร์ต) | [AdminMasterData.tsx:175](src/pages/AdminMasterData.tsx) | แก้ |
| route tree ลูกค้าแยก `/portal/*` นอก MainLayout + redirect ลูกค้าหลัง login (R2) | [App.tsx:32](src/App.tsx), [MainLayout.tsx](src/layouts/MainLayout.tsx) | ใหม่ (เลียน `/handover`) |
| CustomerLayout + หน้าเปล่า | ใหม่ | — |

**เสี่ยง:** R1, R2, R3 อยู่เฟสนี้ทั้งหมด — ต้องเทสต์ว่าลูกค้า login แล้วพิมพ์ `/admin` เข้าไม่ได้จริง
**verify:** สร้างยูสลูกค้าใน dev → login → ยืนยัน redirect เข้า portal + กัน URL-hop + ฐาน Labor ไม่มียูสนี้

---

### Phase 2 — ลูกค้าเปิดเคส → เข้าถัง+ เห็นเคสตัวเอง 📨
**เป้า:** ลูกค้ากรอกฟอร์มย่อ (บังคับชื่อเคส) → สร้าง doc ใน `customerCases` → เห็นในลิสต์ "เคสของฉัน" สถานะ `open`

| ทำ | reuse / ใหม่ |
|---|---|
| ฟอร์มเปิดเคสแบบตัด (ชื่อเคส required, อื่นๆ optional) | ก็อปโครง [ForemanReportModal](src/components/ForemanReportModal.tsx) ตัดทิ้ง |
| เขียน `customerCases` (projectCode/customerId/responsibleForemanId จากยูส) | ใหม่ — pattern `setDoc`/`addDoc` เดิม |
| หน้า "เคสของฉัน" query `where customerId == me` | reuse pattern อ่าน Firestore ของ [CustomerHandover.tsx:148](src/pages/CustomerHandover.tsx) |

**เสี่ยง:** ต่ำ (เขียน collection ใหม่ล้วน ไม่แตะของเดิม)
**verify:** ลูกค้าเปิดเคส → เห็นในลิสต์ + doc โผล่ใน Firestore ถูก field

---

### Phase 3 — โฟร์แมนเห็นถัง + กดรับงาน + 3 แอคชั่น 🧰
**เป้า:** โฟร์แมนเห็นเคสเข้าใน Entry · กดรับงาน · คัดกรอง 3 ทาง (ระดับพื้นฐาน)

| ทำ | reuse / ใหม่ |
|---|---|
| section "เปิดใบงานจากลูกค้า" ใน Entry (gate `roles:['Foreman']`) | แทรกก่อน block แบบร่าง [Entry.tsx:766](src/pages/Entry.tsx) |
| query เคสของโครงการที่โฟร์แมนรับผิดชอบ | reuse filter pattern [Entry.tsx:170](src/pages/Entry.tsx) |
| "กดรับงาน" (claim) → `claimedByForemanId`, status `claimed` | เลียน pattern [isPickedUpBySupport](src/types/index.ts:143) + [AdminAssignHelperModal](src/components/AdminAssignHelperModal.tsx) |
| primitive กลาง "ปิดเคส + ส่งข้อความถึงลูกค้า" (ฐานร่วมของ 3 แอคชั่น) | ใหม่ |
| **รีเจค** — เลือก preset 4-5 ข้อ → status `rejected` | ใหม่ + `rejectReasons.ts` |
| **ต่อยอด** — เปิด ForemanReportModal เติมข้อมูลเดิม → ใบงานจริง เข้า flow Evaluating→แอดมิน | reuse [ForemanReportModal](src/components/ForemanReportModal.tsx) + [Evaluation.tsx](src/pages/Evaluation.tsx) เดิมทั้งเส้น; เซ็ต `linkedWorkOrderId`, status `escalated` |
| **ผสาน** — เลือกใบงานที่ทำ/เสร็จแล้ว → แนบอ้างอิง read-only, status `merged` (R4) | ใหม่ (อ่านอย่างเดียว) |

**เสี่ยง:** ต่อยอดต้องส่งต่อเข้า flow อนุมัติเดิมให้เนียน (ปลายทางมีแอดมินอนุมัติ) · ผสานห้ามเขียนกลับ WO (R4)
**verify:** โฟร์แมนกดครบ 3 แอคชั่น → เคสเปลี่ยนสถานะถูก + ต่อยอดโผล่ในหน้า Evaluation + ผสานไม่แตะ WO เดิม

---

### Phase 4 — ปิดลูปลูกค้า (ติดตาม/ต่อรอง/หลักฐาน) 🔁
**เป้า:** ทุกแอคชั่นสะท้อนกลับให้ลูกค้าติดตามเองได้

| ทำ | reuse / ใหม่ |
|---|---|
| ลูกค้าเห็นเหตุผลรีเจค (เวอร์ชันนุ่มนวล) → **กดยอมรับ** (ปิดเคส) หรือ **ส่งใหม่** (แก้รายละเอียด → กลับเข้าถัง `open`) | ใหม่ — loop ต่อรอง |
| เคส `escalated`/`merged` โชว์ progress ใบงานที่ผูก (read-only, ใช้ `confirmedProgress`) | reuse [jobSla.ts](src/utils/jobSla.ts) + pattern อ่านของ [CustomerHandover](src/pages/CustomerHandover.tsx) |
| ผสาน: ดึง evidenceSnapshot (progress/รูป/วันส่งมอบ) จาก WO มาโชว์ลูกค้า | ใหม่ (อ่านอย่างเดียว, R4) |
| แจ้งเตือน/ไทม์ไลน์ใน thread `messages` | ใหม่ |

**เสี่ยง:** ส่งใหม่ต้องไม่สร้าง doc ซ้ำ (แก้ revision ในเคสเดิม) · ดึงหลักฐานต้อง read-only ล้วน
**verify:** รีเจค→ลูกค้ายอมรับ/ส่งใหม่ครบลูป · เคส escalated โชว์ progress ตรงกับใบงานจริง · ผสานโชว์หลักฐานโดย WO เดิมไม่ขยับ

---

## 4. สรุป reuse vs ใหม่

**ใช้ของเดิมได้เยอะ (~45-50%):**
ลูป login ([AuthContext](src/context/AuthContext.tsx)) · เปิดยูส ([AdminMasterData](src/pages/AdminMasterData.tsx)+[MasterDataModal](src/components/MasterDataModal.tsx)) · ผูกโครงการ (`projectLocationIds`) · ฟอร์มสร้าง ([ForemanReportModal](src/components/ForemanReportModal.tsx)) · flow อนุมัติ ([Evaluation](src/pages/Evaluation.tsx)) · claim analog (support/helper) · pattern อ่าน Firestore ฝั่งลูกค้า ([CustomerHandover](src/pages/CustomerHandover.tsx)) · `confirmedProgress`

**ต้องสร้างใหม่:**
role Customer + gate · portal route tree · collection `customerCases` · ฟอร์มย่อ · section ถังใน Entry · primitive ปิดเคส+ข้อความ · 3 แอคชั่น · preset เหตุผล · ลูปต่อรอง · evidence snapshot

---

## 5. ลำดับแนะนำ
Phase 1 (รากฐาน+security) → 2 (เปิดเคส) → 3 (คัดกรอง) → 4 (ลูป)
แต่ละเฟสจบ = build ผ่าน + demo ได้ ก่อนไปต่อ · โค้ดคุณแก้+เทสต์, **คุณ commit/push เอง** (ตาม [[working-agreement]])
