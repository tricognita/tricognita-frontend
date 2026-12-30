import { ApiError } from "./client";

/**
 * Kubernetes running-image inventory extraction (POST /api/k8s/images).
 * Sends raw YAML/JSON manifests and validates the deduplicated image inventory.
 */
export interface ImageContainer {
  kind: string;
  namespace?: string;
  workload: string;
  container: string;
  init?: boolean;
}

export interface RunningImage {
  image: string;
  digest?: string;
  pinned: boolean;
  containers: ImageContainer[];
}

export interface K8sNotChecked {
  kind: string;
  name: string;
  reason: string;
}

export interface K8sImageInventory {
  images: RunningImage[];
  workloads: number;
  notChecked: K8sNotChecked[];
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

/** null when the answer is not the agreed shape. */
export function toK8sImageInventory(body: unknown): K8sImageInventory | null {
  if (!isObj(body)) return null;
  const { images: rawImages, workloads, not_checked: rawNotChecked } = body;
  if (!Array.isArray(rawImages) || !isCount(workloads)) return null;

  const images: RunningImage[] = [];
  for (const img of rawImages) {
    if (!isObj(img) || !isStr(img.image) || typeof img.pinned !== "boolean" || !Array.isArray(img.containers)) {
      return null;
    }
    if (img.digest !== undefined && !isStr(img.digest)) return null;
    const containers: ImageContainer[] = [];
    for (const c of img.containers) {
      if (!isObj(c) || !isStr(c.kind) || !isStr(c.workload) || !isStr(c.container)) return null;
      if (c.namespace !== undefined && !isStr(c.namespace)) return null;
      if (c.init !== undefined && typeof c.init !== "boolean") return null;
      containers.push({
        kind: c.kind,
        ...(c.namespace !== undefined ? { namespace: c.namespace } : {}),
        workload: c.workload,
        container: c.container,
        ...(c.init !== undefined ? { init: c.init } : {}),
      });
    }
    images.push({
      image: img.image,
      ...(img.digest !== undefined ? { digest: img.digest } : {}),
      pinned: img.pinned,
      containers,
    });
  }

  const notChecked: K8sNotChecked[] = [];
  if (rawNotChecked !== undefined && rawNotChecked !== null) {
    if (!Array.isArray(rawNotChecked)) return null;
    for (const nc of rawNotChecked) {
      if (!isObj(nc) || !isStr(nc.kind) || !isStr(nc.name) || !isStr(nc.reason)) return null;
      notChecked.push({ kind: nc.kind, name: nc.name, reason: nc.reason });
    }
  }

  return { images, workloads, notChecked };
}

export async function extractK8sImages(
  manifest: string,
  contentType = "application/x-yaml",
): Promise<K8sImageInventory> {
  let res: Response;
  try {
    res = await fetch("/api/k8s/images", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": contentType, Accept: "application/json" },
      body: manifest,
    });
  } catch (cause) {
    throw new ApiError(0, `Kubernetes image extraction could not be reached: ${String(cause)}`);
  }
  if (!res.ok) {
    let detail = `${res.status}`;
    let code: string | undefined;
    try {
      const errBody = (await res.json()) as { error?: unknown; message?: unknown };
      if (isStr(errBody.error)) code = errBody.error;
      if (isStr(errBody.message)) detail = errBody.message;
      else if (isStr(errBody.error)) detail = errBody.error;
    } catch {
      // Non-JSON error body keeps status code only.
    }
    throw new ApiError(res.status, `Kubernetes image extraction failed: ${detail}`, code);
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new ApiError(502, "Kubernetes image inventory could not be loaded: the answer could not be read");
  }
  const parsed = toK8sImageInventory(body);
  if (!parsed) {
    throw new ApiError(502, "Kubernetes image inventory could not be loaded: the answer could not be read");
  }
  return parsed;
}
