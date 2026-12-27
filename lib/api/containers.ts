import { ApiError, apiGet } from "./client";

/**
 * The images that run in the customer's containers (GET /api/cloud/containers, and /{id} for the containers of one).
 * An image that nobody scanned is not assessed, which is not the same as no vulnerabilities; clusters that could not
 * be read are listed with the reason.
 */

export interface ContainerImage {
  id: string;
  image: string;
  registry: string;
  /** "": AWS did not report it. */
  digest: string;
  running: number;
  clusters: string[];
  services: string[];
  last_seen_at: string;
  vulnerabilities: { assessed: boolean; reason?: string; counts: Record<string, number>; scanned_at: string | null };
  posture: { assessed: boolean; total: number; items: { id: string; title: string; severity: string }[] };
}

export interface ContainerGap {
  platform: string;
  region: string;
  cluster: string;
  reason: string;
}

export interface ContainerAccount {
  id: string;
  ref: string;
  /** Why nothing, or not every region, is known; "" when there is no such reason. */
  reason: string;
  observed_at: string | null;
  read: number;
  gaps: ContainerGap[];
}

export interface ContainersPage {
  images: ContainerImage[];
  accounts: ContainerAccount[];
  next: number | null;
}

export interface RunningContainer {
  account_id: string;
  region: string;
  cluster: string;
  service: string;
  task: string;
  name: string;
  first_seen_at: string;
  last_seen_at: string;
}

export interface ImageContainers {
  containers: RunningContainer[];
  total: number;
  next: number | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isNext = (v: unknown) => v === null || typeof v === "number";

function imageOk(x: unknown): boolean {
  if (!isObj(x) || ![x.id, x.image, x.registry, x.digest, x.last_seen_at].every(isStr) || typeof x.running !== "number") return false;
  const { vulnerabilities: v, posture: p } = x;
  return Array.isArray(x.clusters) && Array.isArray(x.services) && isObj(v) && typeof v.assessed === "boolean" && isObj(v.counts) &&
    isObj(p) && typeof p.assessed === "boolean" && typeof p.total === "number" && Array.isArray(p.items);
}

export function validateContainers(b: unknown): string | null {
  if (!isObj(b) || !Array.isArray(b.images) || !isNext(b.next)) return "missing list of images";
  if (!b.images.every(imageOk)) return "malformed image";
  // Without this list a reader cannot tell "nothing runs" from "not read".
  const accounts = Array.isArray(b.accounts) && b.accounts.every((a) => isObj(a) && isStr(a.id) && isStr(a.reason) && Array.isArray(a.gaps));
  return accounts ? null : "missing list of accounts";
}

export const CONTAINERS_PATH = "/api/cloud/containers";

export const containersPath = (account: string, q: string, offset: number) =>
  `${CONTAINERS_PATH}?${new URLSearchParams({ ...(account && { cloud_account_id: account }), ...(q && { q }), limit: "50", offset: String(offset) })}`;

export async function fetchContainers(path: string): Promise<ContainersPage> {
  const b = await apiGet<unknown>(path, "container images");
  const problem = validateContainers(b);
  if (problem) throw new ApiError(502, `The container images could not be read: ${problem}.`);
  return b as ContainersPage;
}

export async function fetchImageContainers(path: string): Promise<ImageContainers> {
  const b = await apiGet<unknown>(path, "containers of this image");
  if (!isObj(b) || !Array.isArray(b.containers) || typeof b.total !== "number" || !isNext(b.next)) throw new ApiError(502, "The containers of this image could not be read.");
  return b as unknown as ImageContainers;
}

const UNSCANNED: Record<string, string> = {
  digest_unknown: "AWS did not report the digest of this image, so it cannot be matched to a scan.",
  other_registry: "This image is not in Amazon ECR, so Amazon Inspector does not scan it.",
  not_scanned: "Amazon Inspector has not scanned this image in the last 7 days.",
};

export const unscannedText = (reason: string | undefined) => UNSCANNED[reason ?? ""] ?? "This image was not scanned.";

/** The vulnerabilities of an image in words; zero is said only of a scanned image. */
export function vulnCountText(v: ContainerImage["vulnerabilities"]): string {
  const parts = ["critical", "high", "medium", "low", "informational"].filter((s) => v.counts[s] > 0).map((s) => `${v.counts[s]} ${s}`);
  if (parts.length === 0) return v.assessed ? "None found" : "Not assessed";
  return v.assessed ? parts.join(", ") : `${parts.join(", ")} (from an earlier scan)`;
}

const GAP: Record<string, string> = {
  access_denied: "the scan role may not read it",
  throttled: "AWS limited the requests",
  read_failed: "it could not be read",
  too_many_resources: "it runs more containers than one scan can take",
  cluster_access_needed: "Kubernetes pods can be read only with access that the cluster itself grants",
  function_images_not_read: "some functions run from an image, and the scan role does not ask to read which",
};

const PLATFORM: Record<string, string> = { ecs: "ECS", eks: "EKS", lambda: "Lambda" };

export function gapText(g: ContainerGap): string {
  const what = g.cluster ? `${PLATFORM[g.platform] ?? g.platform} cluster ${g.cluster} in ${g.region}` : `${PLATFORM[g.platform] ?? g.platform} in ${g.region}`;
  return `${what}: ${GAP[g.reason] ?? "it could not be read"}.`;
}

export function accountText(a: ContainerAccount): string | null {
  if (a.reason === "not_scanned") return "No scan has looked at the containers of this account yet.";
  if (a.reason === "connection_changed") return "This connection points at another account since the last scan.";
  if (a.reason) return "The regions of this account could not be listed, so containers may be missing.";
  return null;
}

/** True when every account was read without a gap: only then does an empty list mean that nothing runs. */
export const allRead = (accounts: ContainerAccount[]) => accounts.every((a) => a.reason === "" && a.gaps.length === 0);
