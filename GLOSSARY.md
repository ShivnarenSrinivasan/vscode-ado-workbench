# Azure DevOps Workbench

An all-in-one VS Code workbench for Azure DevOps covering Pull Requests, Boards, and Pipelines.

## Language

### Scope

**Organization**:
The top-level Azure DevOps account that owns **Projects**, identities, and repositories.

**Project**:
An Azure DevOps container within an **Organization** that scopes **Work Items**, **Pipelines**, and Git repositories.

**Team**:
A group within a **Project** that owns a **Board**, backlog, and **Sprint** schedule.

### Boards

**Work Item**:
A tracked unit of work in Azure Boards (such as a User Story, Bug, Task, Feature, or Epic).
_Avoid_: Issue, ticket, card (except for its visual representation on a **Board**)

**Sprint**:
A **Team**'s time-boxed iteration for planning and tracking **Work Items**.
_Avoid_: Milestone, cycle

**Board**:
A column-based visual view of **Work Items** organized by workflow state (such as a **Sprint** board or Kanban board).

### Pipelines

**Pipeline**:
A defined CI/CD automation workflow in a **Project** (YAML or classic).
_Avoid_: Workflow, action, build definition (in UI copy)

**Run**:
A single execution of a **Pipeline**, composed of stages, jobs, and steps.
_Avoid_: Build (in UI copy)
