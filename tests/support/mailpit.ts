const MAILPIT_API = `http://localhost:${process.env.MAILPIT_UI_PORT ?? "8025"}/api/v1`;

type MailpitAddress = { Name: string; Address: string };
type MailpitSummary = { ID: string; Subject: string; From: MailpitAddress; To: MailpitAddress[] };

async function search(query: string): Promise<MailpitSummary[]> {
  const response = await fetch(`${MAILPIT_API}/search?query=${encodeURIComponent(query)}`);
  if (!response.ok) throw new Error(`Mailpit search failed: ${response.status}`);
  return ((await response.json()) as { messages: MailpitSummary[] }).messages;
}

async function waitForSearch(query: string, count: number, timeoutMs: number): Promise<MailpitSummary[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const messages = await search(query);
    if (messages.length >= count || Date.now() > deadline) return messages;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

export function findMessages(to: string): Promise<MailpitSummary[]> {
  return search(`to:"${to}"`);
}

export function waitForMessages(to: string, count = 1, timeoutMs = 5000): Promise<MailpitSummary[]> {
  return waitForSearch(`to:"${to}"`, count, timeoutMs);
}

export function waitForSubject(subject: string, count = 1, timeoutMs = 5000): Promise<MailpitSummary[]> {
  return waitForSearch(`subject:"${subject}"`, count, timeoutMs);
}

export async function readMessageText(id: string): Promise<string> {
  const response = await fetch(`${MAILPIT_API}/message/${id}`);
  if (!response.ok) throw new Error(`Mailpit read failed: ${response.status}`);
  return ((await response.json()) as { Text: string }).Text;
}

export async function deleteMessages(to: string): Promise<void> {
  const messages = await findMessages(to);
  if (messages.length === 0) return;
  await fetch(`${MAILPIT_API}/messages`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ IDs: messages.map(({ ID }) => ID) }),
  });
}
