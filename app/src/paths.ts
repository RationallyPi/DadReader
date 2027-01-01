// Working with folder paths such as "Livestock/Goats".
import type { Folder } from "./engine";

export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const join = (parent: string, name: string) => (parent ? `${parent}/${name}` : name);
export const childrenOf = (folders: Folder[], parent: string) =>
  folders.filter((f) => f.path && parentOf(f.path) === parent);

/** The folder directly inside `parent` that holds `path`, if any. */
export function branch(parent: string, path: string) {
  const rest = parent ? (path.startsWith(`${parent}/`) ? path.slice(parent.length + 1) : "") : path;
  return rest ? join(parent, rest.split("/")[0]!) : undefined;
}
