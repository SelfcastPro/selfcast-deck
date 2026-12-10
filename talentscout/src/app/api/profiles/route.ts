// Retired at Maria's request. Do not fetch the old Apify dataset or erase it.
function retired() {
  return Response.json(
    { error: "TalentScout is retired", code: "module_retired" },
    { status: 410, headers: { "Cache-Control": "no-store" } },
  );
}

export const GET = retired;
export const DELETE = retired;
