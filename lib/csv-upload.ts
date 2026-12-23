import "server-only";
import type { NextRequest } from "next/server";
import { badRequest } from "./http";
import { IMPORT_MAX_BYTES } from "./validators/feedback";

/** Reads and checks the "file" field of a multipart CSV upload. */
export async function readCsvUpload(req: NextRequest) {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw badRequest('Send multipart/form-data with the CSV in a "file" field.');
  }
  const file = form.get("file");
  if (!(file instanceof File)) throw badRequest('Missing "file" field with the CSV upload.');
  if (file.size === 0) throw badRequest("The uploaded file is empty.");
  if (file.size > IMPORT_MAX_BYTES) throw badRequest("CSV files can be at most 2 MB.");
  if (!/\.csv$/i.test(file.name) && !/csv|text\/plain|application\/vnd\.ms-excel/.test(file.type)) {
    throw badRequest("Upload a .csv file.");
  }
  return { form, file: { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) } };
}
