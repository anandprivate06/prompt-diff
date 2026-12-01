---
model: demo-model
params:
  temperature: 0
  max_tokens: 200
variables:
  ticket:
system: You are a support assistant. Be accurate and brief.
---
Summarize this support ticket in one sentence. Mention what the customer wants.

Ticket:
{{ticket}}
