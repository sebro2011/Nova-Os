# Release trust roots

No production key has been invented or provisioned by the coding agent.
Install reviewed RSA 3072–8192-bit **public** keys as `*.pem` here before a
signed release build. PEMs must not be symlinks or group/world writable.
Never place a private key in this directory or anywhere in the repository.

Up to eight pinned public keys can overlap during deliberate rotation.
The updater does not download keys or trust a key supplied with an update.
See `docs/signed-updates-recovery.md` at the repository root.
