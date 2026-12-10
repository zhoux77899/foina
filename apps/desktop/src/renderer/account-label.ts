import type { ChatGptConnection, ModelConfiguration } from "../../../../packages/runtime/src/conversation";

function accountIdentity({ id, email, accountId }: ChatGptConnection) {
  return email ?? accountId ?? id;
}

export function accountLabel(account: ChatGptConnection, connections: ModelConfiguration["connections"]) {
  const identity = accountIdentity(account);
  const sharedIdentity = connections.some((connection) => {
    if (connection.kind !== "chatgpt" || connection.id === account.id) return false;
    return account.email && connection.email
      ? account.email.toLowerCase() === connection.email.toLowerCase()
      : identity === accountIdentity(connection);
  });
  return sharedIdentity ? `${identity} · ${account.id}` : identity;
}
