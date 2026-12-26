/**
 * What a listener answers when handling a request threw. Bun's own answer is a page for developers, with the stack, the
 * paths of the files and lines of their source, and it shows it to whoever sent the request. The log gets all of that.
 */
export function plainError(e: Error): Response {
  console.error("A request failed:", e);
  return Response.json({ error: "Something went wrong in Harmonia. Its log says what." }, { status: 500 });
}
