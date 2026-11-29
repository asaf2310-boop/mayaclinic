// Admin customer search (fictional names). Run: node scripts/test-customer-search.mjs
import assert from "node:assert/strict";
import { buildCustomers, customerMatchesSearch } from "../src/lib/customers.js";

const appointment = (patient_name, patient_phone, patient_email, treatment_name) => ({
  id: patient_phone,
  patient_name,
  patient_phone,
  patient_email,
  treatment_name,
  date: "2026-11-01",
  time: "10:00",
  status: "confirmed",
});

const customers = buildCustomers([
  appointment("נועה דוגמה", "050-0000001", "noa@example.test", "עיסוי שוודי"),
  appointment("יעל  בדויה-לדוגמה", "050-0000002", "yael@example.test", "עיסוי רקמות עמוק"),
  appointment("נועם פיקטיבי", "050-0000003", "Noam@Example.test", "עיסוי שוודי"),
]);

const found = (search) =>
  customers
    .filter((customer) => customerMatchesSearch(customer, search))
    .map((customer) => customer.name.split(" ")[0])
    .sort((a, b) => a.localeCompare(b, "he"));

// Partial first name, surname, full name
assert.deepEqual(found("נוע"), ["נועה", "נועם"]);
assert.deepEqual(found("נועה"), ["נועה"]);
assert.deepEqual(found("פיקט"), ["נועם"]);
assert.deepEqual(found("דוגמה"), ["יעל", "נועה"]);
assert.deepEqual(found("נועה דוגמה"), ["נועה"]);
assert.deepEqual(found("נו דוג"), ["נועה"]);
assert.deepEqual(found("דוגמה נועה"), ["נועה"]);
assert.deepEqual(found("  נועה    דוגמה  "), ["נועה"]);
// Spacing, hyphens and niqqud in names
assert.deepEqual(found("יעל בדויה"), ["יעל"]);
assert.deepEqual(found("בדויה לדוגמה"), ["יעל"]);
assert.deepEqual(found("בדויה-לדוגמה"), ["יעל"]);
assert.deepEqual(found("נֹועָה"), ["נועה"]);
// Existing phone, email and treatment matching
assert.deepEqual(found("050-0000002"), ["יעל"]);
assert.deepEqual(found("0000003"), ["נועם"]);
assert.deepEqual(found("noam@example"), ["נועם"]);
assert.deepEqual(found("רקמות עמוק"), ["יעל"]);
assert.deepEqual(found("שוודי"), ["נועה", "נועם"]);
// Empty and unmatched
assert.equal(found("").length, 3);
assert.equal(found("   ").length, 3);
assert.deepEqual(found("נועה פיקטיבי"), []);
assert.deepEqual(found("אין כזה"), []);

console.log("customer search tests passed");
