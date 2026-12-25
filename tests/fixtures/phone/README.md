Samples for the phone link tests.

- `speech.ogg`, `meta.json`: what the phone app sends. The speech is macOS `say` text, converted to Ogg Opus, mono, 16 kHz, 32 kbps with PyAV.
- `speech.ogg.age`, `meta.json.age`: the same two files encrypted by kage 0.2.0 (the Kotlin age library the phone app uses) to the public key on the second line of `test-key.txt`, with `Age.encryptStream` and one `X25519Recipient`.
- `test-key.txt`: a throwaway X25519 key pair made for these tests, secret key first. It protects nothing.
