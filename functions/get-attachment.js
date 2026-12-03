// functions/get-attachment.js
// Serves a stored file from Netlify Blobs by filename

import { getStore } from "@netlify/blobs";

export const config = { path: "/api/attachments/file/:filename" };

export default async function handler(req, context) {
  const filename = context.params.filename;
  if (!filename) return new Response("Not found", { status: 404 });

  try {
    const store = getStore("attachments");
    const blobKey = `files/${filename}`;
    const result = await store.getWithMetadata(blobKey, { type: "arrayBuffer" });

    if (!result) return new Response("File not found", { status: 404 });

    // Show photos and PDFs in the browser; send everything else as a download,
    // so an uploaded web page or script can never run as this site.
    const stored = String(result.metadata?.contentType || "").toLowerCase();
    const inline = /^(image\/(jpeg|png|webp|gif)|application\/pdf)$/.test(stored);
    const contentType = inline ? stored : "application/octet-stream";
    const name = String(result.metadata?.originalName || filename).replace(/[^\w .()-]/g, "_").slice(0, 150);

    return new Response(result.data, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=31536000",
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${name}"`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    console.error("Get attachment error:", err);
    return new Response("Error fetching file", { status: 500 });
  }
}
