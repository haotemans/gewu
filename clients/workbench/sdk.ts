export type Doc = { id: string; book: string; rev: number; title: string; kind: string };
export type RecordDoc = Doc & { content: { kind: string; text: string; prompt: string; response: string } };
export type Activity = {
  id: string;
  topic: string;
  step: string;
  book: string;
  streak: number;
  attempts: number;
};
export type Progress = { attempts: number; earned: number; possible: number };
export type Config = { model: string | null; demo: boolean };
export type Source = { id: string; rev: number; part: number };
export type Exercise = { prompt: string; exercise: { kind: string; choices?: string[] }; back?: string };
export type Part = { part: number; label: string; text: string };
export type Answer = { correct: boolean; answer: unknown; explanation: string };
export const endpoint = "http://127.0.0.1:8792/ui/";
async function post<T>(op: string, body: unknown, file?: File): Promise<T> {
  const res = await fetch(endpoint + op, {
    method: "POST",
    headers: {
      "x-gewu-client": "workbench",
      "content-type": file ? "application/octet-stream" : "application/json",
    },
    body: file ? await file.arrayBuffer() : JSON.stringify(body),
  });
  if (!res.ok)
    throw new Error(
      res.status === 409 ? "操作未完成，请检查资料版本和输入内容" : "本地服务拒绝访问 " + res.status,
    );
  return (await res.json()) as T;
}
export function query<T>(op: string, args: object = {}): Promise<T> {
  return post<T>("query", { op, ...args });
}
export function run<T>(command: object, request = crypto.randomUUID()): Promise<T> {
  return post<T>("run", { request, command });
}
export const api = {
  status: () => post<Config>("status", {}),
  list: (book?: string, text = "", archived = false) => post<Doc[]>("list", { book, text, archived }),
  get: (id: string) => query<RecordDoc>("get", { id }),
  apply: (change: object) => run<{ id: string; rev: number }>({ op: "apply", change }),
  async create(title: string, book?: string, text = "") {
    const id = crypto.randomUUID();
    return api.apply({
      op: "create",
      id,
      title,
      book: book || id,
      content: book ? { kind: "note", text } : { kind: "book" },
    });
  },
  import: (book: string, file: File) =>
    post<{ indexed: boolean }>("import/" + book + "/" + encodeURIComponent(file.name), {}, file),
  ask: (book: string, context: object, digest: string, prompt: string, topic?: string) =>
    post<{ id: string; draft?: string }>("ask", { allow_cloud: true, book, context, digest, prompt, topic }),
};

export type Draft = {
  draft: string;
  activity: { topic: string; prompt: string; exercise: unknown; explanation: string };
};
