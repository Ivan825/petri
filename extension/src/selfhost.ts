import * as vscode from "vscode";

// Flagsmith's own docker-compose (github.com/Flagsmith/flagsmith), trimmed to
// what experimentation needs: Postgres, the API/UI and the task processor
// (which computes exposures and results). EXPERIMENTATION_ENABLED turns on the
// Experiments API; events are stored in the same Postgres.
const COMPOSE = `name: petri-flagsmith
x-env: &env
  DATABASE_URL: postgresql://postgres:password@postgres:5432/flagsmith
  USE_POSTGRES_FOR_ANALYTICS: 'true'
  ENVIRONMENT: production
  DJANGO_ALLOWED_HOSTS: '*'
  FLAGSMITH_DOMAIN: localhost:8000
  DJANGO_SECRET_KEY: \${DJANGO_SECRET_KEY:-change-me-petri-local}
  WAREHOUSE_CREDENTIALS_SECRET: \${WAREHOUSE_CREDENTIALS_SECRET:-change-me-petri-local}
  TASK_RUN_METHOD: TASK_PROCESSOR
  EXPERIMENTATION_ENABLED: 'true'
volumes:
  pgdata:
services:
  postgres:
    image: postgres:15.5-alpine
    restart: unless-stopped
    environment: { POSTGRES_PASSWORD: password, POSTGRES_DB: flagsmith }
    volumes: [pgdata:/var/lib/postgresql/data]
    healthcheck: { test: ['CMD-SHELL', 'pg_isready -d flagsmith -U postgres'], interval: 2s, timeout: 2s, retries: 20, start_period: 20s }
  migrate-db:
    image: docker.flagsmith.com/flagsmith/flagsmith:latest
    command: [migrate]
    environment: *env
    depends_on: { postgres: { condition: service_healthy } }
  flagsmith:
    image: docker.flagsmith.com/flagsmith/flagsmith:latest
    restart: unless-stopped
    command: [serve]
    environment: *env
    ports: ['127.0.0.1:8000:8000']   # local only; put a TLS proxy in front to expose it
    depends_on: { migrate-db: { condition: service_completed_successfully } }
  task-processor:
    image: docker.flagsmith.com/flagsmith/flagsmith:latest
    restart: unless-stopped
    command: run-task-processor
    environment: *env
    depends_on: { migrate-db: { condition: service_completed_successfully } }
`;

export async function startSelfHosted(ctx: vscode.ExtensionContext): Promise<void> {
  const dir = vscode.Uri.joinPath(ctx.globalStorageUri, "selfhost");
  await vscode.workspace.fs.createDirectory(dir);
  const file = vscode.Uri.joinPath(dir, "docker-compose.yml");
  await vscode.workspace.fs.writeFile(file, new TextEncoder().encode(COMPOSE));
  const terminal = vscode.window.createTerminal({ name: "Flagsmith (self-hosted)", cwd: dir.fsPath });
  terminal.show();
  terminal.sendText("docker compose up -d && echo 'Flagsmith is starting on http://localhost:8000'");

  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Starting self-hosted Flagsmith with experimentation…", cancellable: true }, async (_p, token) => {
    for (let i = 0; i < 120 && !token.isCancellationRequested; i++) {
      try { if ((await fetch("http://localhost:8000/health/liveness/")).ok) return; } catch { /* not up yet */ }
      await new Promise((r) => setTimeout(r, 2000));
    }
  });
  await vscode.workspace.getConfiguration("petri").update("apiUrl", "http://localhost:8000/api/v1", vscode.ConfigurationTarget.Global);
  const next = await vscode.window.showInformationMessage(
    "Flagsmith is running on localhost:8000. Create your admin account there, then copy an API key (Organisation Settings › API Keys) and connect.",
    "Open Flagsmith", "Connect",
  );
  if (next === "Open Flagsmith") await vscode.env.openExternal(vscode.Uri.parse("http://localhost:8000"));
  if (next === "Connect") await vscode.commands.executeCommand("petri.connect");
}
