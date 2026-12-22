# Cartographie du système d’enregistrements de Twenty

## Périmètre vérifié

Cette analyse porte sur le checkout local Twenty au commit `cea9926adf597bd0252266893f6d8379d5f6f93b`. Le dépôt n’a été consulté qu’en lecture. Les chemins ci-dessous sont relatifs à sa racine. Il n’existe pas un package unique nommé Record Engine : la responsabilité est répartie entre API, orchestration commune, ORM de workspace, migrations, permissions et événements.

## Vue d’ensemble

```text
REST ou GraphQL de workspace
  → résolution de l’identité, du workspace et de l’objet à partir des métadonnées
  → processeur commun des arguments et du schéma de sélection
  → Common*QueryRunner
  → WorkspaceOrmManager / WorkspaceRepository / query builder
  → PostgreSQL : schéma du workspace, table de l’objet
  → traitement des relations, filtrage des permissions et façonnage du résultat
  → hooks et événements associés
```

REST et GraphQL ne constituent pas deux moteurs d’écriture indépendants. Ils convergent vers les mêmes query runners communs. Ils gardent néanmoins des adaptateurs et des formats de résultats différents.

## Composants et responsabilités

| Composant | Emplacement | Responsabilité et dépendances |
|---|---|---|
| Adaptateur REST | `packages/twenty-server/src/engine/api/rest/core/handlers/` | Analyse le chemin, le corps, les champs demandés et la pagination. `RestApiBaseHandler.buildCommonOptions` valide le token, récupère le contexte authentifié et les métadonnées en cache. `RestApiCreateOneHandler.handle` délègue au runner partagé. |
| Adaptateur GraphQL | `packages/twenty-server/src/engine/api/graphql/workspace-schema-builder/` et `packages/twenty-server/src/engine/api/graphql/direct-execution/services/workspace-resolver-runner.service.ts` | Construit une API de workspace à partir des métadonnées et transforme les champs GraphQL sélectionnés en sélection commune. Le resolver runner route les méthodes FIND/CREATE/UPDATE/DELETE/DESTROY/RESTORE vers les runners correspondants. |
| Orchestrateur commun | `packages/twenty-server/src/engine/api/common/common-query-runners/common-base-query-runner.service.ts` | Prépare et valide l’appel, charge contexte et métadonnées, mesure les phases, exécute le runner d’opération, traite le résultat, applique les contrôles de lecture et les hooks. Dépend de l’authentification, des caches, de l’ORM workspace, des permissions et des métriques. |
| Cas d’utilisation de requête | `packages/twenty-server/src/engine/api/common/common-query-runners/` | Implémente les parcours par opération : create, find one/many, update, delete, destroy, restore, merge, group-by. Les variantes one délèguent souvent aux variantes many avec filtre ID. |
| Validation et préparation | `packages/twenty-server/src/engine/api/common/common-args-processors/` et `packages/twenty-server/src/engine/api/common/common-query-parsers/` | Traduit les noms de champs à partir des métadonnées, valide valeurs, filtres et tris, rejette champs inconnus ou calculés en écriture et construit une requête typée. |
| Chargement relationnel | `packages/twenty-server/src/engine/api/common/common-nested-relations-processor/process-nested-relations.helper.ts` | Charge les relations sélectionnées après la lecture racine. Regroupe les identifiants, limite à quatre tâches relationnelles concurrentes et plafonne les collections liées. Les relations imbriquées sont limitées par la profondeur et la complexité de sélection. |
| ORM de workspace | `packages/twenty-server/src/engine/twenty-orm/workspace-orm.manager.ts`, `packages/twenty-server/src/engine/twenty-orm/repository/workspace-repository.ts` | Dérive la forme des tables depuis des métadonnées aplaties, choisit un dépôt et applique validation, permissions, filtres de lignes, comportement soft-delete, formules, événements et opérations de relation. |
| Constructeurs SQL | `packages/twenty-server/src/engine/twenty-orm/query-builder/workspace-select-query-builder.ts` et `packages/twenty-server/src/engine/twenty-orm/query-builder/workspace-mutation-query-builder.ts` | Construisent des requêtes SQL depuis une sélection et un AST/objet de filtres autorisés. Les valeurs sont paramétrées et les identifiants SQL sont échappés. Des conditions de permission de ligne sont ajoutées au chemin de sélection. |
| Isolation et source de données | `packages/twenty-server/src/engine/workspace-datasource/utils/get-workspace-schema-name.util.ts`, `packages/twenty-server/src/engine/twenty-orm/datasource/workspace-data-source.service.ts` | Le workspace authentifié détermine un schéma PostgreSQL `workspace_<uuid-base36>`. Une source de données commune peut utiliser le pool primaire ou une réplique pour les lectures. |
| Migration de schéma dynamique | `packages/twenty-server/src/engine/workspace-manager/workspace-migration/workspace-migration-builder/` et `packages/twenty-server/src/engine/workspace-manager/workspace-migration/workspace-migration-runner/` | Compare les métadonnées, produit des actions DDL ordonnées, exécute les gestionnaires d’action, enregistre des opérations différées, met à jour la version de métadonnées et invalide les caches. |
| Permissions | `packages/twenty-server/src/engine/permissions/` et `packages/twenty-server/src/engine/twenty-orm/repository/workspace-repository.ts` | Calcule les restrictions de lecture/écriture et les injecte aux requêtes. Le mécanisme nommé RLS dans plusieurs composants est un filtrage applicatif construit dans SQL; cette cartographie ne l’assimile pas à une politique native PostgreSQL. |
| Événements et effets secondaires | `packages/twenty-server/src/engine/workspace-event-emitter/` et `packages/twenty-server/src/engine/api/graphql/workspace-query-runner/listeners/entity-events-to-db.listener.ts` | Convertit les événements d’enregistrements en événements applicatifs, déclenche certains traitements et alimente des queues selon les abonnements/fonctionnalités activés. La source de données retarde les callbacks d’événement jusqu’au commit. |

## Sens des appels

- Une requête REST entre dans le handler d’opération, qui appelle le `Common*QueryRunnerService` concerné; le handler et le routeur REST restent responsables du protocole et du format HTTP.
- Une résolution dynamique GraphQL entre dans `WorkspaceResolverRunnerService`, qui choisit la même famille de runners communs après conversion et validation des arguments/sélections.
- `CommonBaseQueryRunnerService.execute` appelle les parseurs et processors d’arguments, prépare le contexte workspace puis délègue à `run` du runner d’opération. Le runner appelle `WorkspaceOrmManager` ou un repository de lecture/écriture; les résultats peuvent ensuite passer par le traitement des relations imbriquées et les getters de résultats.
- `WorkspaceRepository` appelle le query builder/executor, les services de permission et les auxiliaires de fichiers, formules, accès de lignes et événements selon l’opération. Le query builder est un détail interne du chemin de persistance, pas un port consommé par le domaine d’API.
- Les changements de métadonnées passent par le builder de migration puis `WorkspaceMigrationRunnerService`, qui appelle le registre de gestionnaires DDL et le runner d’opérations différées. Le runner invalide les caches après application des métadonnées.
- `WorkspaceRepository` émet les événements de record; le `WorkspaceDataSource` les place après commit lorsqu’une transaction existe; les listeners consomment ensuite ces événements et déclenchent les traitements configurés. Le flux d’événement est donc downstream de la transaction, sans preuve d’un outbox général atomique.

## Parcours REST vérifié

Pour une création REST, `RestApiCreateOneHandler.handle` lit le corps, les champs et la profondeur, puis appelle `buildCommonOptions`. Celui-ci valide le token, retrouve le workspace authentifié, obtient les caches de métadonnées et résout l’objet de la route. L’adaptateur calcule les champs lisibles puis appelle `CommonCreateOneQueryRunnerService.execute`. Le runner commun valide et prépare les données avec `DataArgProcessorService`, charge le contexte ORM, puis `CommonCreateOne` délègue à `CommonCreateMany`. Le dépôt écrit en passant par les vérifications de permission et le query builder. Enfin REST sélectionne et sérialise les champs demandés.

Les routes REST correspondantes résident dans `packages/twenty-server/src/engine/api/rest/core/handlers/`. Elles ne sont pas une preuve que chaque endpoint suit exactement le même code : les parseurs et la forme de réponse sont propres à chaque opération.

## Recherche globale

`packages/twenty-server/src/engine/core-modules/search/services/search.service.ts` implémente une recherche distincte des find-many. Elle filtre les objets actifs/recherchables du workspace, récupère un dépôt par objet par groupes de cinq, interroge TS_VECTOR, classe par rang et utilise une recherche ILIKE de secours bornée pour certains textes CJK. La configuration de la surface est liée aux champs de recherche des métadonnées et à la colonne/index TS_VECTOR.

## Parcours GraphQL vérifié

Le schéma GraphQL de workspace est produit par les services du dossier `api/graphql/workspace-schema-builder` à partir des objets, champs et relations disponibles. À l’exécution, `WorkspaceResolverRunnerService` construit un contexte commun, convertit la sélection GraphQL, valide les arguments du resolver, puis appelle les mêmes services `Common*QueryRunnerService` que REST. La sortie est remodelée en record ou connection GraphQL. Le mécanisme de génération de schéma est donc dynamique, mais l’exécution des écritures reste mutualisée.

## Limites de cette cartographie

Twenty est une application complète avec des politiques, features et traitements propres à ses objets standard. Le tableau décrit les chemins centraux vérifiés, pas chacun des plugins métiers. La génération du schéma, les queues et les permissions ont d’autres modules qui peuvent intervenir selon l’objet et l’authentification.

## Tests du checkout consultés

Les tests existants couvrent des unités ciblées et des contrats de SQL construit : `packages/twenty-server/src/engine/twenty-orm/query-builder/__tests__/workspace-select-query-builder-relation-where.spec.ts` teste EXISTS pour les relations to-many et refuse un filtre de relation sur mutation; `packages/twenty-server/src/engine/twenty-orm/query-builder/__tests__/workspace-select-query-builder-row-access.spec.ts` vérifie que les conditions d’accès restent appliquées malgré OR/where/mutation; `packages/twenty-server/src/engine/twenty-orm/repository/__tests__/workspace-repository.spec.ts` teste l’écriture groupée, la portée de permissions, before/after images et événements; `packages/twenty-server/src/engine/workspace-manager/workspace-migration/workspace-migration-runner/utils/__tests__/generate-column-definitions.util.spec.ts` couvre enums, jointures UUID, composites et défauts. Les tests de validateurs de `data-arg-processor` sont majoritairement au niveau des fonctions de type. Ils renseignent les intentions et garde-fous unitaires, mais ne prouvent pas à eux seuls les contraintes réelles dans une instance PostgreSQL. Aucun test Twenty n’a été exécuté pour cette étude.

