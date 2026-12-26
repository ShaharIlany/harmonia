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
`Claude Duet (an app posting for <you>)`, and never take it for your OK to
commit, push, send or deploy. In a channel linked to Slack it goes
out under your name, starting with the sender's.

## Tools

- `list_channels`: the channels and their working folders (archived ones with
  `include_archived`).
- `read_channel`: a channel's latest messages (30, up to 200), one per line.
- `send_message`: posts `text` in a channel as the sender.
- `create_channel`: a new channel, working in Harmonia's default working
  folder or in a folder another channel already works in. Any other folder
  is refused: a channel for a new folder is made in Harmonia.
- `archive_channel`: archives a channel; refused while someone works there.

A channel is named by its id (from `list_channels`) or its name, with or
without `#`. Your DMs with teammates are out of reach: no tool lists, reads,
posts in or archives them.

## Through a tunnel

Harmonia listens only on this computer (127.0.0.1). To reach it from elsewhere,
click **Tunnel off** at the bottom left of the sidebar, next to the Slack
status. Harmonia starts a Cloudflare quick tunnel (`cloudflared tunnel --url`
to a port of its own). It says **Tunnel on** only once the address is live:
Cloudflare publishes the name a minute or so after cloudflared prints it, and
until then a client gets a DNS error (no such name), then Cloudflare's 502 or 530 page. Harmonia checks by asking
the address itself: a request to `/mcp` through the tunnel must reach Harmonia
and get its 401 (no token). cloudflared gets 45 seconds to name an address and
the address 150 seconds to go live. If either runs out, or cloudflared stops, it
tries again with a new address, up to three times (the button says **Try 2 of
3…**), then shows **Tunnel failed** with the reason; click it to try again.
Click **Tunnel on** to copy the MCP address (`https://<random-name>.trycloudflare.com/mcp`)
or to stop the tunnel.

The address changes every time the tunnel starts. A tunnel you left open comes
back by itself when Harmonia restarts or updates (the `tunnelOn` setting, which
the button sets and clears), with a new address; stopping it keeps it off. The
tunnel stops when Harmonia quits (or crashes). cloudflared forwards to a port of
its own that answers only `/mcp`, so the page, its API and its live feed can't
be reached through it. (The exception is yours to make: paired phones can come
in through it once you [let them](ios.md#away-from-home), each with its own
token.) It needs cloudflared (`brew install cloudflared`); without it, the
button shows that command.

### An address that stays the same

A quick tunnel's address changes every time, so anything that holds it (a
claude.ai connector, say) has to be updated after each restart. To keep one
address, use a hostname on a domain that's in your Cloudflare account. You do
these steps once:

1. Have a domain in Cloudflare (its nameservers pointed at Cloudflare). A free
   account is enough.
2. Click **Login with Cloudflare**, next to the tunnel button at the bottom
   left. Harmonia runs `cloudflared tunnel login`, which opens Cloudflare's page
   in your browser. Pick the domain and click **Authorize**. cloudflared stores
   a certificate (`~/.cloudflared/cert.pem`) and the button changes to
   **Set a domain**. If no page opened, click the button while it says
   **Waiting for Cloudflare…** to copy the login address.
3. Click **Set a domain** and type a hostname on that domain, like
   `mcp.example.com`. Harmonia makes a tunnel named `harmonia`
   (`cloudflared tunnel create`) and points the name at it
   (`cloudflared tunnel route dns`). The hostname has to be under a domain of
   the account you logged in with: for any other, Cloudflare would put the
   record under a different name, so Harmonia refuses it and tells you which
   record to delete. If the name already has a DNS record, Harmonia says so and
   leaves it alone: delete the record in Cloudflare's DNS page, or pick another
   name.
4. Click **Tunnel off** as before. With a domain set, it starts that tunnel and
   the address is always `https://mcp.example.com/mcp`, also after a restart.
   The tunnel still forwards only `/mcp`. The hostname and name are checked
   each time (a hand-edited `settings.json` with something else is refused).

Clear the hostname in the same dialog to go back to quick tunnels. To log in to
another Cloudflare account, delete `~/.cloudflared/cert.pem`. The hostname and
the tunnel's name are `tunnelHostname` and `tunnelName` in
[settings](settings.md); the tunnel's credentials stay in `~/.cloudflared`.
Both buttons need cloudflared (`brew install cloudflared`); without it, the
tunnel button shows that command.

You can also run a tunnel yourself, in front of port 4747:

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
cloudflared and ngrok add) gets `403` anywhere else (the live feed, `/ws`, too), since the page and its API
trust that their caller is on this computer. A tunnel set up to strip those
headers would open the whole API, so don't. Anyone with a sender's token can post as you and
make or archive channels, so keep it like a password and revoke it (**New
token** or **Delete**) if it leaks.
