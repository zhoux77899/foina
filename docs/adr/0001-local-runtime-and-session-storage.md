# Local Runtime and Session storage

Foina runs one Runtime process per operating-system user. The desktop opens a workspace through Electron and then connects to the Runtime. Future clients use the same application interface. Closing a client leaves the Runtime available to other clients.

The Runtime holds a SQLite write transaction on a dedicated local ownership database for its lifetime. A competing process that cannot acquire the transaction exits. Clients reconnect to the elected process through a discovery record published after the socket is listening. The operating system releases the lock when the process exits, allowing a subsequent launch to recover ownership. The ownership database stays separate from Session storage so the lifetime lock leaves Session writes free to commit.

The Runtime stores the discovery record in a directory restricted to the current user. Clients and the Runtime verify possession of the discovery secret before exchanging requests over a Windows named pipe or a Unix socket. The Electron renderer uses a narrow preload bridge. The main process checks that a requested Session belongs to a workspace opened by the desktop before returning details or writing its ID to the clipboard.

The shared application interface creates, lists, and opens Sessions. The Runtime uses a canonical directory path to identify the workspace and persists Session metadata in SQLite. Desktop project IDs stay in the desktop preferences file. A blank desktop draft lives in the window until the first send is introduced in [Issue #4](https://github.com/zhoux77899/foina/issues/4). [RFC #1](https://github.com/zhoux77899/foina/issues/1) · [Issue #3](https://github.com/zhoux77899/foina/issues/3)
