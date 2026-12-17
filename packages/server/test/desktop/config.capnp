using Workerd = import "/workerd/workerd.capnp";

# The desktop viewer and a stand-in desktop, for desktop-viewer.workerd.test.ts.
# The test serves `http` on a free port with --socket-addr.
const config :Workerd.Config = (
  services = [
    (name = "viewer", worker = (
      modules = [(name = "viewer.js", esModule = embed "dist/viewer.js")],
      compatibilityDate = "2026-12-16",
      bindings = [(name = "DESKTOP", service = "desktop")]
    )),
    (name = "desktop", worker = (
      modules = [(name = "desktop.js", esModule = embed "dist/desktop.js")],
      compatibilityDate = "2026-12-16"
    )),
  ],
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "viewer")]
);
