import {
  TECHNICAL_REQUIREMENTS_MAX_IMAGE_BYTES,
  TECHNICAL_REQUIREMENTS_MAX_PAGES,
  TECHNICAL_REQUIREMENTS_PAGE_COUNT_HEADER,
  type TechnicalRequirementsZoom,
} from "@imbc/contracts";

import { ApiError } from "@/lib/api";

export interface RequirementsScope {
  expectedAccountId: string;
  expectedOrganizationId: string;
}

export type RequirementsReader = "manufacturer" | "staff";
export const requirementsPath: Record<RequirementsReader, string> = {
  manufacturer: "/v1/technical-requirements",
  staff: "/v1/staff/technical-requirements",
};

const magic = [137, 80, 78, 71, 13, 10, 26, 10];

/** Reads only bounded PNG data through the BFF. No PDF, object URL or persistent browser storage. */
export async function readRequirementsPage(
  scope: RequirementsScope,
  product: string,
  document: string,
  page: number,
  zoom: TechnicalRequirementsZoom,
  signal: AbortSignal,
  reader: RequirementsReader = "manufacturer",
) {
  return readProtectedPage(`/api${requirementsPath[reader]}/${product}/documents/${document}/page`,scope,page,zoom,signal);
}

export async function readProtectedPage(absolutePath:string,scope:RequirementsScope,page:number,zoom:TechnicalRequirementsZoom,signal:AbortSignal,context:Record<string,string>={}){
  const response = await fetch(absolutePath, {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal,
    headers: { accept: "image/png", "content-type": "application/json", ...context },
    body: JSON.stringify({ ...scope, page, zoom }),
  });
  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as { code?: string; title?: string } | null;
    throw new ApiError(response.status, problem?.code ?? "viewer_error", problem?.title ?? response.statusText);
  }
  const pages = Number(response.headers.get(TECHNICAL_REQUIREMENTS_PAGE_COUNT_HEADER));
  const size = Number(response.headers.get("content-length"));
  if (!response.body || response.headers.get("content-type") !== "image/png" || !Number.isInteger(pages) ||
    pages < page || pages > TECHNICAL_REQUIREMENTS_MAX_PAGES || !Number.isInteger(size) || size < 45 ||
    size > TECHNICAL_REQUIREMENTS_MAX_IMAGE_BYTES) throw new Error("invalid_requirements_page");
  const bytes = new Uint8Array(size);
  const stream = response.body.getReader();
  try {
    let offset = 0;
    for (;;) {
      const chunk = await stream.read();
      signal.throwIfAborted();
      if (chunk.done) break;
      if (offset + chunk.value.length > size) throw new Error("invalid_requirements_page");
      bytes.set(chunk.value, offset);
      offset += chunk.value.length;
    }
    if (offset !== size || magic.some((value, i) => bytes[i] !== value)) throw new Error("invalid_requirements_page");
  } finally {
    await stream.cancel().catch(() => undefined);
    stream.releaseLock();
  }
  const src = await new Promise<string>((resolve, reject) => {
    const image = new FileReader();
    const cancel = () => image.abort();
    const done = () => signal.removeEventListener("abort", cancel);
    image.onload = () => { done(); resolve(String(image.result)); };
    image.onerror = image.onabort = () => { done(); reject(new Error("requirements_page_cancelled")); };
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    image.readAsDataURL(new Blob([bytes.buffer], { type: "image/png" }));
  });
  signal.throwIfAborted();
  return { src, pages };
}
