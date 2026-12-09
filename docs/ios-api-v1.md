# LearnHarness iOS API contract v1

Version 1 is the method-and-path allowlist for authenticated private Tailscale Serve requests. The server returns 403 for all other Serve requests, including the web UI and admin routes.

Requests use the Mac's HTTPS Tailscale Serve origin. Serve adds the identity header. Use `Content-Type: application/json` on JSON POSTs and accept additional response properties. Path IDs are opaque strings and must be URL-encoded. The examples show only fields used by the client.

| Operation | Method and path | Request | Success |
| --- | --- | --- | --- |
| Today and skill path | `GET /api/study-goals?tz=America%2FDenver` | IANA device time zone in query | Today projection below |
| Start or resume block | `POST /api/study-goals/launch` | `{"goalId":"g","skillId":"s","type":"teach","tz":"America/Denver"}` | Launch projection below |
| Skip block until tomorrow | `POST /api/study-goals/skip` | `{"goalId":"g","skillId":"s","tz":"America/Denver"}` | `{"ok":true}`; reload Today |
| Open or refresh chat | `GET /api/chats/c` | Chat ID in path | Chat projection below |
| Send text | `POST /api/chat` | `{"chatId":"c","input":{"type":"text","text":"My message"}}` | `{"ok":true}`; then attach to SSE |
| Stream or reattach | `GET /api/chats/c/stream` | Chat ID in path | `text/event-stream` |
| Back or next block | `POST /api/study-goals/navigate` | `{"chatId":"c","tz":"America/Denver","next":true}` | Launch projection or JSON `null` |
| Start or resume rehearsal | `POST /api/study-goals/rehearsal` | `{"goalId":"g","withProblems":false}` | Rehearsal projection below |
| Submit rehearsal | `POST /api/study-goals/rehearsal` | `{"goalId":"g","id":"r","answers":{"q":"0"}}` | Same projection with `result` |

Navigation and rehearsal are supplied by the fork's [Study Goals exam-ready PR](https://github.com/dgrant10/learnharness/pull/4). Both routes require that server change.

## Today and ACT 301 skill path

```json
{
  "queue": {
    "localDate": "2026-12-09",
    "upcoming": [{"id":"b","goalId":"g","skillId":"s","type":"teach","minutes":15,"deadlineAt":null}],
    "done": []
  },
  "goals": [{
    "id": "g",
    "course": "ACT 301",
    "title": "ACT 301 Final",
    "skills": [{"id":"s","name":"Inventory valuation","partLabels":["Multiple choice"],"order":0}],
    "format": {"parts":[{"itemType":"multiple-choice","itemCount":30}]}
  }],
  "progress": [{"goalId":"g","skills":[{"skillId":"s","status":"gap"}]}]
}
```

Join blocks to goals and skills by ID. Use `course` when present, falling back to `title`. Use the server's `localDate` for Today and the skill's `partLabels` for the part. `deadlineAt` is an optional display date represented as epoch milliseconds or null. Block types are `teach` and `practice`. A started row may carry `chatId`. The ACT 301 skill path uses goal skills ordered by `order`, and status comes from the matching progress entry (`gap`, `learning`, `reopened`, `verified`).

## Chat

Example launch projection.

```json
{"chatId":"c","title":"Inventory valuation","openingText":"Let’s study inventory valuation.","needsOpening":true}
```

Open the record first. If `needsOpening` is true, `hasMessages` is false, and the chat is idle, submit `openingText` through the text route. Refetch before retrying an ambiguous POST to avoid duplicate learner turns. Use `next:false` to leave the study chat and return to Today. A `409` indicates a turn is still running.

Example chat projection.

```json
{
  "id":"c",
  "title":"Inventory valuation",
  "messages":[
    {"role":"user","text":"My message"},
    {"role":"assistant","text":"Let’s work through it."}
  ],
  "hasMessages":true,
  "turnInFlight":false
}
```

The chat, send, stream and navigation routes serve only chats launched by a study block. Any other chat ID, including an older chat mapped onto a skill, returns `404`. A block left before any learner work releases its chat. Messages contain the visible text and its role in server order. Source quotes, names and locators in a stored opening prompt are left out. While `turnInFlight` is true, attach to the stream. Optional `turnError` contains a fixed failure message. `POST /api/chat` accepts only `chatId` and an input object containing `type: "text"` and a nonempty `text` string.

Example SSE frames.

```text
data: {"type":"text_delta","text":"Let’s work"}

data: {"type":"text_delta","text":" through it."}

data: [DONE]
```

Append text deltas to an empty live buffer on each attachment, including reattachment. Replies from Claude models arrive when each message completes rather than word by word, so that failed or aborted replies are never shown. An idle stream sends `[DONE]` immediately. A failure can precede completion with `{"type":"error","errorText":"The study reply failed. Try again from your Mac or iPhone."}`. Refetch the record on settlement or after a dropped connection. The turn continues on the Mac when the stream disconnects.

## Rehearsal

```json
{
  "id": "r",
  "items": [
    {"id":"q","kind":"multiple-choice","question":"Which method applies?","choices":["FIFO","LIFO"]}
  ],
  "result": {
    "score":0.8,
    "verdicts":[{"itemId":"q","correct":true,"solution":"FIFO applies."}]
  }
}
```

The initial response omits `result`. Submit one nonempty string per item ID. For multiple choice use a zero-based choice index encoded as a string. A `problem` item has a prompt without choices and takes written work. Display `score` as a percentage and compare it with `0.80` for ACT 301. Submitting an already graded rehearsal returns the stored result.

## Errors

Failed API calls return a fixed, status-based `{"error":"Human-readable description"}` without provider detail. A tailnet access refusal returns `403`. Display the server's refusal when available. A transport failure calls for a connection retry. Refresh state before offering to repeat a write whose response was lost.
