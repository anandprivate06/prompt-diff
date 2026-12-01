---
model: demo-model
params: { temperature: 0 }
variables: [ticket]
---
Classify the ticket. Reply with JSON: {"category": "billing" | "shipping" | "other", "urgent": boolean}

{{ticket}}
