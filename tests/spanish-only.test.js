// npm test   (node --test tests/*.test.js)
// Owner (2026-12-11): scrapers must not queue titles that are only in Spanish.
import test from "node:test";
import assert from "node:assert/strict";
import { contentFilter } from "../src/pipeline.js";

const f = (title, note = "") => contentFilter({ title, note, age_min: 0, age_max: 8, event_date: "2026-12-15" });

test("Spanish-only titles are dropped", () => {
  for (const t of ["Cuentacuentos para la familia", "Cuentacuentos para la familia / Quédense a jugar", "Niños Creativos",
    "¡Celebremos el Año Nuevo al Mediodía!", "Yoga en español", "Bienestar sensorial en el otoño", "Hora de cuentos para bebés",
    "BLDG 61: Diseña una bolsa personalizad"]) {
    assert.equal(f(t), "spanish-only", t);
  }
});

test("bilingual or English titles stay", () => {
  for (const t of ["Kids Game / Los niños juegan", "Bilingual Storytime en español/English", "Spanish Storytime", "Piñata Party",
    "Cinco de Mayo Family Fun", "Baby Bounce", "Lotería Mexicana", "Storytime en español", "Family Storytime"]) {
    assert.notEqual(f(t), "spanish-only", t);
  }
});

test("a Spanish-only description under an unclear title is dropped; an English one is not", () => {
  const es = "Cuentos, canciones, rimas y diversión para niños y sus familias en la biblioteca con nuestros amigos";
  assert.equal(f("Familia Aventura", es), "spanish-only");
  assert.notEqual(f("Familia Aventura", "Relax and play games with friends at your own pace in a fun, welcoming space for the family"), "spanish-only");
});
