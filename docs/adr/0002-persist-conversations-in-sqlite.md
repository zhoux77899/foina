# Persist conversations and Runs in SQLite

Foina's desktop and terminal clients need to see the same ordered conversation, including the visible part of an interrupted or canceled reply. The local Runtime owns the writes. A first submission can create the Session, its first user message, and a Run together.

Store Session metadata, model references, messages, and Run status in `sessions.sqlite`. SQLite commits related changes together and gives a reconnecting client a consistent snapshot. The Runtime commits the first reply fragment immediately and batches subsequent fragments before sending them to clients. A terminal transition saves the visible reply and Run result together.

Export a conversation to JSON Lines on demand. A per-Session log would make individual files easier to inspect. Coordinating that log with the Session catalog would add recovery work across two stores.

On Windows, use `%LOCALAPPDATA%\foina` for Runtime data. The updated Runtime acquires the legacy ownership lock before copying the previous Session database. The old copy stays available for recovery. Use `~/.foina` for user configuration such as provider definitions. Store credentials separately in the Runtime directory restricted to the current user.

[RFC #1](https://github.com/zhoux77899/foina/issues/1) · [Issue #4](https://github.com/zhoux77899/foina/issues/4) · [Local Runtime ownership](0001-local-runtime-and-session-storage.md)
