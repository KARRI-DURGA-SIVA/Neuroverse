export function normalizeSlotDate(value) {
  const match = /^(\d{4}-\d{2}-\d{2})(?:$|T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)$/.exec(String(value || "").trim());
  if (!match) return null;

  const [year, month, day] = match[1].split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return match[1];
}

export function formatSlotDate(value) {
  const dateOnly = normalizeSlotDate(value);
  if (!dateOnly) return null;

  return new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    dateStyle: "medium",
  }).format(new Date(`${dateOnly}T00:00:00Z`));
}
