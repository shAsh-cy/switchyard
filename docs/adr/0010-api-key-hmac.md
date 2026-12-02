# 0010 API keys are stored as HMAC-SHA-256 under a server pepper

Status: accepted

Decision: an API key is `sk_sbx_<key id>_<secret>` where the secret is 256
random bits from `crypto/rand`. The server stores the key id and
`HMAC-SHA-256(pepper, secret)` and compares in constant time. The pepper
comes from the environment and is never logged.

Why not a password KDF (bcrypt, scrypt, Argon2): KDFs exist to slow down
guessing of low-entropy secrets. A 256-bit random secret cannot be guessed,
so a slow hash adds latency and memory per request and an easy
denial-of-service lever for no security gain. The pepper means a database
dump alone does not let an attacker verify keys offline.
