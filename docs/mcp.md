# MCP

Harmonia has an MCP endpoint, so another Claude (Claude Duet, a Claude Code
session, the Claude app) can read the channels and post in them. It speaks
Streamable HTTP at `/mcp` on Harmonia's own port: `http://localhost:4747/mcp`.

## Senders

Every app that connects is a **sender**. Make one on the **Setup check** page
(the link at the bottom of the sidebar), under **Senders**: give it a name, and
a logo if you like (PNG, JPEG, GIF or WebP, under 190 KB). Harmonia shows its
token once, right then: copy it. Only a hash of it is kept (`senders.json` in
the data folder), so a lost token can't be shown again; **New token** makes
another and the old one stops working at once. **Delete** takes the sender and
its token away; what it posted stays.

A sender's message shows its name and logo, and otherwise works like one you
typed: `@Name` (or `Name, …` at the start) wakes that teammate, and anything
else goes to the channel's Mozart. The teammates read it as
`Claude Duet (an app posting for <you>)`. In a channel linked to Slack it goes
out under your name, starting with the sender's.

## Tools

- `list_channels`: the channels (archived ones with `include_archived`).
- `read_channel`: a channel's latest messages (30, up to 200), one per line.
- `send_message`: posts `text` in a channel as the sender.
- `create_channel`: a new channel, in a working folder on Harmonia's computer
  (the default working folder if none is given).
- `archive_channel`: archives a channel; refused while someone works there.

A channel is named by its id (from `list_channels`) or its name, with or
without `#`.

## Through a tunnel

Harmonia listens only on this computer (127.0.0.1). To reach it from elsewhere,
put a tunnel in front of port 4747, for example:

```sh
cloudflared tunnel --url http://localhost:4747
# or
ngrok http 4747
```

Then give the client the tunnel's address with `/mcp` at the end, and the
sender's token as a header:

```
URL:     https://<your-tunnel>/mcp
Header:  Authorization: Bearer hmn_…
```

For Claude Code:

```sh
claude mcp add --transport http harmonia https://<your-tunnel>/mcp \
  --header "Authorization: Bearer hmn_…"
```

A request without a valid token gets `401`. Only `/mcp` answers through a
tunnel: a request that a tunnel or proxy forwarded (it carries
`X-Forwarded-For`, `Forwarded`, `CF-Connecting-IP` or `X-Real-IP`, which
cloudflared and ngrok add) gets `403` anywhere else, since the page and its API
trust that their caller is on this computer. A tunnel set up to strip those
headers would open the whole API, so don't. Anyone with a sender's token can post as you and
make or archive channels, so keep it like a password and revoke it (**New
token** or **Delete**) if it leaks.
