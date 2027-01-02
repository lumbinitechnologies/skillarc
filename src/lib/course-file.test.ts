import { test } from "node:test"
import { strict as assert } from "node:assert"
import { validCourseBytes, maxCourseFileBytes } from "./course-file"

test("course file extension, metadata and signature agree", () => {
  const text = Buffer.from("Study log")
  const pdf = Buffer.from("%PDF-1.4\nsample\n%%EOF")
  assert.equal(validCourseBytes("paper.pdf","application/pdf",pdf),true)
  assert.equal(validCourseBytes("paper.pdf","application/pdf",text),false)
  assert.equal(validCourseBytes("paper.pdf","text/plain",pdf),false)
  assert.equal(validCourseBytes("paper.png","image/png",pdf),false)
  assert.equal(validCourseBytes("paper.docx","application/vnd.openxmlformats-officedocument.wordprocessingml.document",text),false)
  assert.equal(validCourseBytes("file.html","text/html",text),false)
  assert.equal(validCourseBytes("test.txt","text/plain",Buffer.alloc(0)),false)
  assert.equal(validCourseBytes("test.txt","text/plain",Buffer.from([0,1])),false)
  assert.equal(validCourseBytes("test.csv","text/csv",text),true)
  assert.equal(validCourseBytes("test.py","application/octet-stream",text),true)
  assert.equal(validCourseBytes("test.txt","text/plain",Buffer.alloc(maxCourseFileBytes+1)),false)
})
