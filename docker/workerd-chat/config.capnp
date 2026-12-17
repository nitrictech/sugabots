using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "sugabots", worker = (
      modules = [(name = "worker.js", esModule = embed "dist/worker.js")],
      compatibilityDate = "2026-12-16",
      compatibilityFlags = ["nodejs_als"],
      bindings = [
        (name = "WORKSPACE", durableObjectNamespace = (className = "Workspace")),
        (name = "CHATS", durableObjectNamespace = (className = "Chat")),
        (name = "OWNER_KEY", fromEnvironment = "OWNER_KEY"),
        (name = "MEMBER_KEY", fromEnvironment = "MEMBER_KEY"),
        (name = "OUTSIDER_KEY", fromEnvironment = "OUTSIDER_KEY"),
        (name = "SPLIT", fromEnvironment = "PROOF_SPLIT_CHATS"),
        (name = "FAULT", fromEnvironment = "PROOF_FAULT")
      ],
      durableObjectNamespaces = [
        (className = "Workspace", uniqueKey = "workspace-v1", enableSql = true),
        (className = "Chat", uniqueKey = "chat-v1", enableSql = true)
      ],
      durableObjectStorage = (localDisk = "state")
    )),
    (name = "internet", network = (allow = [])),
    (name = "state", disk = (path = "/data", writable = true))
  ],
  sockets = [(name = "http", address = "*:8080", http = (), service = "sugabots")]
);
