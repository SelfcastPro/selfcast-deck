// The old Apify webhook is closed. No payloads are read, stored or forwarded.
export async function POST() {
  return Response.json(
    { error: "TalentScout is retired", code: "module_retired" },
    { status: 410, headers: { "Cache-Control": "no-store" } },
  );
}
