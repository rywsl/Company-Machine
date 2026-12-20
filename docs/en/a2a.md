[Guide index](README.md) · [Runtime and operations](runtime.md) · [简体中文](../zh-CN/a2a.md)

# Connect to external agents over A2A

**Only the Foreman accepts conversations initiated by external agents.** Administrators can separately allow the Foreman and selected Operators to contact a peer. An Operator can read replies and continue a conversation it started. MAO exposes no endpoint for initiating a conversation with an Operator.

| Goal | Action in **Settings → A2A connections** |
| --- | --- |
| Contact a peer | Select **Add connection**, preview the peer's Agent Card and authorize local senders |
| Receive requests from new agents | Enable **Accept connection requests from external agents**, enter the public HTTPS base URL and save |
| Limit inbound access to conversation | Pair a dedicated inbound Bearer token in advance or approve a verified request. Keep **Conversation only** selected |
| Accept delegated runs | Choose one active business system and check its inputs, permissions, costs and external effects |

## Set up addresses and credentials

Configure a working [Foreman runtime](getting-started.md) and secure administrative access. To receive messages, route the two paths below through an HTTPS reverse proxy to MAO. Preserve the method, body, `Authorization` and `A2A-Version` headers. Keep settings, preview and other management APIs private.

- `GET /.well-known/agent-card.json` serves the Foreman's public Agent Card. It returns 404 when new requests are disabled.
- `POST /api/v1/a2a/foreman` accepts JSON-RPC requests authenticated by a dedicated Bearer token.

For **Public HTTPS base URL of this instance**, enter only the origin, such as `https://factory.example`. Check that an external client can retrieve the card and that it advertises the correct endpoint. MAO fetches cards and sends messages over public HTTPS on port 443, without following redirects. Omit embedded credentials, query strings and fragments.

Use separate tokens for each direction. The sender keeps the token and the receiver checks its fingerprint. The fingerprint is `sha256:` followed by the lowercase hexadecimal SHA-256 digest of the UTF-8 bytes of the raw token. Exclude the `Bearer ` prefix, quotes and trailing newline. MAO accepts 32–256 random Bearer characters for inbound access. Keep administrative tokens, model API keys and reverse-direction tokens separate. Enter a token only in its password field or the authorization header. Keep it out of cards, messages, logs and reviews.

## Add a peer

1. As an administrator, open **Add connection**, paste the HTTPS URL of the peer's Agent Card and select **Preview**. Expand **Agent Card** to check the recipient domain, endpoint, skills and operator identity. The message endpoint can be on a different domain from the card.
2. Allow the Foreman to send or select individual Operators under **Stations allowed to initiate messages**. If the peer requires Bearer authentication, enter the raw outbound token. For inbound-only access you can supply just the inbound token. Select **Confirm addition**.
3. For two MAO instances, enable incoming requests on both first. When the peer advertises the `mao.foreman` skill and a local sender is authorized, leaving the outbound token blank generates one automatically. The first message includes the local card. Use a known independent channel to compare your **Outbound token fingerprint** with the other administrator's **Inbound token fingerprint**. The receiving Foreman gets the first request after approval. Starting conversations in the opposite direction requires separate authorization and verification.

If a client cannot attach its card to the first message, preconfigure an inbound token when adding the peer and arrange pairing over a secure channel. Stored tokens are never displayed. Leaving the outbound token blank during an update preserves the existing token.

## Review a first contact

The console checks for requests periodically. **External agent requests a connection** shows the agent's description, first request, inbound fingerprint and card. The sender supplies both the description and the card. Verify the organization, domain, request and complete token fingerprint through a previously established contact. Matching fingerprints establish only that the same token is in use.

- **Later** dismisses this prompt. Reopen the pending request from Settings.
- **Reject** declines the request. The sender sees `TASK_STATE_REJECTED` when polling.
- **Approve** sends the first request to the Foreman. The default permits conversation only, with no outbound or execution grants. If you select a business system, the first request may itself trigger a run. Review it before approval.

**Turning off incoming requests stops discovery and new applications only.** Existing connections stay active. Expand the connection and select **Revoke → Confirm revocation** to end access. Check messages already sent and runs already started separately. Changing the delegated system invalidates tasks and contexts under the previous grant.

## External client example

MAO supports text-only A2A 1.0 JSON-RPC `SendMessage` and `GetTask`. Replace the sample hosts, card and token with your own. For an unknown sender, attach the card using MAO's first-contact field `params.metadata.agentCard` and omit `contextId` and `taskId`. Paired clients may omit this metadata.

~~~http
POST /api/v1/a2a/foreman HTTP/1.1
Host: factory.example
Content-Type: application/json
A2A-Version: 1.0
Authorization: Bearer <dedicated-token>
~~~

~~~json
{
  "jsonrpc": "2.0",
  "id": "rpc-1",
  "method": "SendMessage",
  "params": {
    "message": {
      "messageId": "atlas-20261220-001",
      "role": "ROLE_USER",
      "parts": [{"text": "Which fields are required for a shipment quote?"}]
    },
    "configuration": {
      "returnImmediately": true,
      "acceptedOutputModes": ["text/plain"]
    },
    "metadata": {
      "agentCard": {
        "name": "Atlas",
        "description": "Shipping quote assistant",
        "version": "1.0.0",
        "supportedInterfaces": [{
          "url": "https://atlas.example/a2a",
          "protocolBinding": "JSONRPC",
          "protocolVersion": "1.0"
        }],
        "capabilities": {},
        "defaultInputModes": ["text/plain"],
        "defaultOutputModes": ["text/plain"],
        "skills": [{
          "id": "quotes",
          "name": "Shipping quotes",
          "description": "Prepare shipment estimates",
          "tags": ["shipping"]
        }]
      }
    }
  }
}
~~~

Keep `result.task.id`. While waiting for approval, `result.task.status.state` is `TASK_STATE_AUTH_REQUIRED`. Poll the same endpoint with the same headers and token. Replace the placeholder with the returned task ID.

~~~json
{
  "jsonrpc": "2.0",
  "id": "rpc-2",
  "method": "GetTask",
  "params": {"id": "<result.task.id>"}
}
~~~

`GetTask` returns the task directly in `result`. Poll again later for `TASK_STATE_SUBMITTED` or `TASK_STATE_WORKING`. On completion, read the text in `result.status.message.parts`. To continue, send a new `messageId` and the returned `contextId`, omitting the previous `taskId`. Reuse a message ID only for an identical retry. The inbound limit is 128 KiB per request with up to 32 text parts and 16,384 UTF-16 code units after joining. File exchange, streaming and push callbacks are unavailable.

## Reviews, delegated runs and troubleshooting

Try asking the Foreman to “Contact Atlas and ask which fields a quote requires. Send only the question.” Authorized local agents use `a2a.list` to check peers and their latest reviews, `a2a.send` to send and `a2a.get` to poll. Outbound task and context handles are scoped to the connection and originating Foreman session or Operator run attempt. MAO keeps up to 4,096 handles in process memory. After a restart, eviction or change in the peer's configuration, check what the peer already processed before starting again.

Use `a2a.review` after contact to record a positive, cautionary or negative assessment with a brief factual reason. Exclude private message contents. Expand a connection for its 30 most recent reviews. **Previous positive reviews confer no rights.** For an incoming delegation, the Foreman must verify the request and successfully record `positive` in the current turn before starting one run under the authorized system's existing parameter contract. A `caution` or `negative` verdict blocks the run. The external session's mailbox prevents forwarding to other agents and changing factory settings. Refer high-risk requests to a local administrator. An external reply cannot establish a Machine delivery. For local Harnesses, consider the file and network privileges of the host account.

For version error `-32009`, check the `A2A-Version: 1.0` header. If a blocking request times out after 30 seconds, continue with `GetTask` using `error.data.taskId`.

For HTTP 401, check the direction, token, incoming request setting and revocation status. HTTP 429 indicates too many pending applications. Clear the backlog before retrying. For JSON-RPC `-32602`, check the card, request fields and message ID. For `-32004`, wait for approval or task completion before sending a new message. Even with HTTP 200, check for a JSON-RPC `error` and inspect the task state.
