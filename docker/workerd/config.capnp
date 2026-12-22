using Workerd = import "/workerd/workerd.capnp";
using Renderer = import "../../dist/renderer/export-renderer.capnp";

# Only the gateway has a socket. The application and the renderer run as
# private services in this process. Paths for disk services are relative
# to the working directory or supplied with --directory-path.
const config :Workerd.Config = (
  services = [
    (name = "gateway", worker = (
      modules = [(name = "gateway.js", esModule = embed "../../dist/gateway.js")],
      compatibilityDate = "2026-12-10",
      bindings = [
        (name = "SERVER", durableObjectNamespace = (serviceName = "app", className = "Server")),
        (name = "WORKSPACES", durableObjectNamespace = (serviceName = "app", className = "Workspace")),
        (name = "WEB", service = "web"),
        (name = "TRUST_PROXY", fromEnvironment = "TRUST_PROXY"),
        (name = "PUBLIC_URL", fromEnvironment = "PUBLIC_URL"),
        (name = "CONTENT_ORIGIN", fromEnvironment = "CONTENT_ORIGIN")
      ]
    )),
    (name = "app", worker = (
      modules = [(name = "worker.js", esModule = embed "../../dist/worker.js")],
      compatibilityDate = "2026-12-10",
      globalOutbound = "public",
      bindings = [
        (name = "SERVER", durableObjectNamespace = (className = "Server")),
        (name = "WORKSPACES", durableObjectNamespace = (className = "Workspace")),
        (name = "DISK", service = "files"),
        (name = "SUGABOTS_BOOT_ID", fromEnvironment = "SUGABOTS_BOOT_ID"),
        (name = "EXPORT_RENDERER", service = (name = "renderer", entrypoint = "ExportRendererEntrypoint")),
        (name = "TRUSTED_EGRESS", service = "trusted"),
        (name = "PUBLIC_URL", fromEnvironment = "PUBLIC_URL"),
        (name = "CHAT_FILE_MAX_BYTES", fromEnvironment = "CHAT_FILE_MAX_BYTES"),
        (name = "WEB_APP_URL", fromEnvironment = "WEB_APP_URL"),
        (name = "CONTENT_ORIGIN", fromEnvironment = "CONTENT_ORIGIN"),
        (name = "NODE_ENV", fromEnvironment = "NODE_ENV"),
        (name = "BETTER_AUTH_SECRET", fromEnvironment = "BETTER_AUTH_SECRET"),
        (name = "SECRETS_ENCRYPTION_KEY", fromEnvironment = "SECRETS_ENCRYPTION_KEY"),
        (name = "SIGNUP_MODE", fromEnvironment = "SIGNUP_MODE"),
        (name = "REQUIRE_EMAIL_VERIFICATION", fromEnvironment = "REQUIRE_EMAIL_VERIFICATION"),
        (name = "EMAIL_PROVIDER", fromEnvironment = "EMAIL_PROVIDER"),
        (name = "EMAIL_TRANSACTIONAL_FROM", fromEnvironment = "EMAIL_TRANSACTIONAL_FROM"),
        (name = "EMAIL_WEBHOOK_URL", fromEnvironment = "EMAIL_WEBHOOK_URL"),
        (name = "EMAIL_WEBHOOK_TOKEN", fromEnvironment = "EMAIL_WEBHOOK_TOKEN"),
        (name = "EMAIL_RESEND_API_KEY", fromEnvironment = "EMAIL_RESEND_API_KEY"),
        (name = "ALLOW_UNSAFE_WORKSPACE_URLS", fromEnvironment = "ALLOW_UNSAFE_WORKSPACE_URLS"),
        (name = "ALLOW_PRIVATE_WEB_FETCH_NETWORK", fromEnvironment = "ALLOW_PRIVATE_WEB_FETCH_NETWORK"),
        (name = "SUGABOTS_VERSION", fromEnvironment = "SUGABOTS_VERSION"),
        (name = "SUGABOTS_COMMIT", fromEnvironment = "SUGABOTS_COMMIT"),
        (name = "OTEL_EXPORTER_OTLP_ENDPOINT", fromEnvironment = "OTEL_EXPORTER_OTLP_ENDPOINT"),
        (name = "OTEL_EXPORTER_OTLP_HEADERS", fromEnvironment = "OTEL_EXPORTER_OTLP_HEADERS"),
        (name = "OTEL_TRACES_EXPORTER", fromEnvironment = "OTEL_TRACES_EXPORTER"),
        (name = "OTEL_LOGS_EXPORTER", fromEnvironment = "OTEL_LOGS_EXPORTER"),
        (name = "OTEL_RESOURCE_ATTRIBUTES", fromEnvironment = "OTEL_RESOURCE_ATTRIBUTES"),
        (name = "OTEL_SERVICE_NAME", fromEnvironment = "OTEL_SERVICE_NAME"),
        (name = "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", fromEnvironment = "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT"),
        (name = "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT", fromEnvironment = "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT")
      ],
      # These keys identify the namespaces on disk. Never change them on upgrade.
      durableObjectNamespaces = [
        (className = "Server", uniqueKey = "sugabots", enableSql = true),
        (className = "Workspace", uniqueKey = "workspaces", enableSql = true)
      ],
      durableObjectStorage = (localDisk = "state")
    )),
    (name = "renderer", worker = Renderer.exportRenderer),
    (name = "web", disk = (path = "packages/web/dist")),
    (name = "state", disk = (path = "/data/state", writable = true)),
    (name = "files", disk = (path = "/data/files", writable = true)),
    (name = "internet", network = (allow = [])),
    (name = "public", network = (allow = ["public"], tlsOptions = (trustBrowserCas = true))),
    # Only clients enabled explicitly by the operator use this binding.
    (name = "trusted", network = (
      allow = ["public", "private", "local"],
      deny = ["169.254.0.0/16", "::ffff:169.254.0.0/112", "fe80::/10", "100.100.100.200/32", "fd00:ec2::254/128"],
      tlsOptions = (trustBrowserCas = true)
    ))
  ],
  sockets = [(name = "http", address = "127.0.0.1:3000", http = (), service = "gateway")]
);
