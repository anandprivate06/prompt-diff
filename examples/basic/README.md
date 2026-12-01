# Example: summarize + triage prompts

Runs offline with the mock provider. From a scratch copy of this folder:

```bash
git init -q && git add -A && git commit -qm base
cp prompts/summarize.v2.md.txt prompts/summarize.md   # change the prompt
npx prompt-diff run --base HEAD
```

The v2 prompt switches to bullet points. The `double-charge` case regresses (the
bullets no longer say "refund"); `late-package` keeps passing; `triage` is unchanged.
`pricing.example.yaml` holds illustrative numbers for the fake model, not real prices.
