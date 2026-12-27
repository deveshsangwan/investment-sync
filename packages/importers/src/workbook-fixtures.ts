import * as XLSX from "xlsx";

export function writeWorkbook(workbook: XLSX.WorkBook) {
  const content: unknown = XLSX.write(workbook, {
    type: "buffer",
    bookType: "xlsx",
  });
  if (!Buffer.isBuffer(content)) throw new Error("Expected workbook bytes");

  return content;
}
