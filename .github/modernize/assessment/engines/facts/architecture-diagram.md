# Architecture Diagram

CodeFlow is a web workbench for requirements, UI design, coding, and testing. One API process coordinates the workflows and selects each module's persistence backend.

## Application Architecture

<!-- mermaid-checked: no \n, no em-dash/en-dash, no {} in labels, subgraphs are id["label"], arrows are -->|"label"|, all subgraphs closed by end, ids unique -->
```mermaid
flowchart TD
    subgraph AppClient["Web client"]
        AppBrowser["React workspaces"]
    end
    subgraph AppServer["Node.js API"]
        AppHttp["Express API and session authentication"]
        AppWorkflows["Requirements, UI design, coding and testing"]
        AppAgents["Controlled agent sessions"]
    end
    subgraph AppData["Persistence"]
        AppMysql[("MySQL records")]
        AppDisk[("Local JSON records and files")]
    end
    subgraph AppExternal["Integrations"]
        AppOAuth["GitHub OAuth"]
        AppCopilot["GitHub Copilot"]
        AppGit["Remote Git repositories"]
    end
    AppBrowser -->|"HTTP API"| AppHttp
    AppHttp -->|"OAuth login"| AppOAuth
    AppHttp -->|"Authenticated operations"| AppWorkflows
    AppWorkflows -->|"Selected backend"| AppMysql
    AppWorkflows -->|"JSON records or file assets"| AppDisk
    AppWorkflows -->|"Role-bound requests"| AppAgents
    AppAgents -->|"Model sessions"| AppCopilot
    AppWorkflows -->|"Repository operations"| AppGit
```

### Technology Stack Summary

| Layer | Technology | Version | Purpose |
|---|---|---|---|
| Client | React and Vite | 19 and 8 | Workspaces and frontend build |
| API | Node.js, TypeScript and Express | TypeScript 6 and Express 5 | Authentication, APIs and workflow coordination |
| Persistence | MySQL and local filesystem | MySQL 5.7.35+ or 8.0.16+ | Records, JSON files and asset storage |
| Model integration | GitHub Copilot SDK | 1.x | Controlled model sessions |

### Data Storage & External Services

Task, requirements and test records can use MySQL or local JSON according to `TASK_STORAGE`. UI design records inherit that setting unless `UI_DESIGN_STORAGE=json` explicitly selects local JSON. Files such as UI image assets remain under `DATA_DIR` in either mode. GitHub OAuth supplies identity, Copilot supplies model sessions, and Git operations use approved remote repositories.

### Key Architectural Decisions

- The API owns state, validation and approvals; model responses are proposals.
- The UI Design override does not switch other modules, copy records between backends, or fall back on MySQL failure.
- The local UI Design backend uses a writable, persistent `DATA_DIR/ui-design` in a single-instance deployment.

## Component Relationships

<!-- mermaid-checked: no \n, no em-dash/en-dash, no {} in labels, subgraphs are id["label"], arrows are -->|"label"|, all subgraphs closed by end, ids unique -->
```mermaid
flowchart LR
    subgraph CompPresentation["Presentation"]
        CompWorkspace["UI Design workspace"]
        CompRoutes["UI Design HTTP routes"]
    end
    subgraph CompBusiness["Business logic"]
        CompService["UiDesignService"]
        CompModel["CopilotUiDesignModel"]
    end
    subgraph CompData["Persistence adapters"]
        CompRepo["UiDesignRepository"]
        CompJson["JSON repository"]
        CompMysql["MySQL repository"]
    end
    subgraph CompInfra["Infrastructure"]
        CompAuth["Session and request guards"]
        CompRuntime["UI Design storage initialization"]
        CompFiles[("Local image assets")]
    end
    CompWorkspace -->|"HTTP requests"| CompRoutes
    CompAuth -.->|"Checks identity and origin"| CompRoutes
    CompRoutes -->|"Owner-scoped actions"| CompService
    CompService -->|"Requests proposals"| CompModel
    CompService -->|"Reads and writes records"| CompRepo
    CompService -->|"Stores or reads image files"| CompFiles
    CompRuntime -->|"Selects one adapter"| CompRepo
    CompRepo -->|"Local mode"| CompJson
    CompRepo -->|"MySQL mode"| CompMysql
```

### Component Inventory

| Component | Layer | Type | Responsibility |
|---|---|---|---|
| `UiDesignWorkspace` | Presentation | React workspace | Edits design drafts and displays styles and assets |
| `server/http/ui-design.ts` | Presentation | Routing | Checks requests and delegates authenticated operations |
| `UiDesignService` | Business logic | Service | Manages drafts, snapshots, versioned libraries, and approvals |
| `CopilotUiDesignModel` | Business logic | Model adapter | Generates structured proposals without executing them |
| `UiDesignRepository` | Data access | Repository contract | Reads and writes owner-scoped records with version checks |
| `server/ui-design/repository.ts` | Data access | Adapters | Stores records as JSON or MySQL rows, and stores local image assets |
| `server/ui-design/runtime.ts` | Infrastructure | Startup assembly | Selects the configured backend, acquires a lease, and recovers records |
| `server/security` | Infrastructure | Authentication and access checks | Establishes identity and validates request origin |
