// node tests/textDir.test.ts
// Intent: text direction is set per row, so Hebrew rows read right to left and
// English rows left to right inside the same meeting (the redesign's brief).
import assert from "node:assert/strict";
import { textDir } from "../src/renderer/src/textDir.ts";

assert.equal(textDir("בואו נתחיל. מה הסטטוס של ההגירה לשרתים החדשים?"), "rtl");
assert.equal(
  textDir("Quick note in English: the staging dashboard is at version 2.4 now."),
  "ltr",
);

// a Hebrew sentence that opens with an English term stays right to left;
// dir="auto" would take its direction from "API"
assert.equal(textDir("API חדש עלה אתמול לסביבת הבדיקות"), "rtl");
// and an English sentence quoting one Hebrew word stays left to right
assert.equal(textDir("The team calls this step הגירה in the plan"), "ltr");

// numbers, times and punctuation carry no direction of their own
assert.equal(textDir("10:30 - 11:00"), "ltr");
assert.equal(textDir("ב-10:30 נפגשים שוב, 3 אנשים"), "rtl");
assert.equal(textDir(""), "ltr");

console.log("textDir ok");
