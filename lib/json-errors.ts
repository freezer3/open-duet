/** Route handlers that throw (full disk, busy or unreachable database) end as an
 *  empty 500. Callers always parse JSON, so give every API failure a JSON body. */
export async function withJsonErrors(handle: () => Promise<Response>): Promise<Response> {
  let response: Response;
  try {
    response = await handle();
  } catch (error) {
    console.error("API request failed:", error);
    response = new Response(null, { status: 500 });
  }
  if (response.status < 500 || response.body) return response;
  return Response.json(
    { error: "Agency could not finish this request. Try again in a moment." },
    { status: response.status, headers: { "cache-control": "no-store" } },
  );
}
