# Rapport d’initialisation de Solvia Core

Rapport initial du 15 décembre 2026, mis à jour le 19 décembre 2026 après la première implémentation du Metadata Engine.

## 1. Ce qui existe

Solvia Core est un monolithe modulaire Nx/Yarn avec une API NestJS, un worker, REST, GraphQL Yoga, PostgreSQL/TypeORM, Redis/BullMQ, configuration Zod et outils Jest/Oxlint/Oxfmt. Le Metadata Engine fournit maintenant les définitions d’objets, champs et relations, avec un domaine indépendant des adaptateurs et une API REST versionnée.

Le moteur stocke des métadonnées. Il ne crée pas de tables d’enregistrements dynamiques et ne contient pas encore de moteur métier, de permissions métier ou de workflows.

## 2. Structure actuelle

~~~text
solvia-core/
├── apps/
│   ├── solvia-api/          # composition NestJS, REST et GraphQL Yoga
│   └── solvia-worker/       # contexte pour les traitements asynchrones futurs
├── packages/
│   ├── core/                # service de santé et types indépendants
│   ├── metadata-engine/     # domaine, cas d’usage et port de persistance
│   ├── database/            # TypeORM, PostgreSQL, entités et migration metadata
│   ├── rest/                # contrôleurs de santé et de métadonnées
│   ├── graphql/             # schéma statique de santé
│   ├── infrastructure/      # Redis, BullMQ et API OpenTelemetry
│   └── shared/              # configuration d’environnement Zod
├── docs/architecture/metadata-engine/
│   ├── TWENTY_METADATA_ENGINE_AUDIT.md
│   └── METADATA_ENGINE_*.md
├── docs/decisions/
├── docker/docker-compose.yml
├── nx.json
├── package.json
├── tsconfig.base.json
├── .yarnrc.yml
├── yarn.lock
└── README.md
~~~

## 3. Technologies et versions

Les versions retenues proviennent des manifests et du `yarn.lock` du checkout Twenty local. Le détail, y compris les différences de patches locaux, est dans [TECH_STACK_DECISIONS.md](../decisions/TECH_STACK_DECISIONS.md).

| Technologie | Version retenue |
| --- | --- |
| Node.js | 26.13.1 ; plage déclarée `^26.5.1` |
| Yarn | 4.18.1 |
| Nx | 24.0.6 |
| TypeScript | 5.9.3 |
| NestJS common/core/platform-express | 12.3.0 |
| NestJS CLI | 12.0.10 |
| NestJS GraphQL / Yoga | 14.1.0 / 5.24.6 |
| TypeORM / `@nestjs/typeorm` / pg | 0.3.31 / 12.0.2 / 8.12.0 |
| ioredis / BullMQ | 5.10.1 / 5.78.0 |
| Zod | 4.6.7 |
| Jest / Supertest | 29.7.0 / 6.3.4 |
| Oxlint / Oxfmt | 1.53.0 / 0.72.0 |
| Images Docker PostgreSQL / Redis | 16 / 7 |

## 4. Choix architecturaux

- Nx et Yarn Workspaces organisent applications et packages sans importer les conventions produit de Twenty.
- `@solvia/metadata-engine` possède les règles, validations, cas d’usage et l’interface `MetadataRepository`. Il ne dépend ni de NestJS, ni de TypeORM, ni de REST/GraphQL ou Redis.
- `@solvia/database` implémente le repository en PostgreSQL. Les métadonnées sont normalisées en objets, champs et relations dans `solvia_metadata`; JSONB ne stocke que les contraintes de champs.
- Les mutations passent par des transactions, des verrous PostgreSQL et des versions attendues. Les lectures de pages regroupent leurs enfants et évitent un N+1.
- Les routes REST metadata sont sous `/v1/metadata/workspaces/:workspaceId`. PostgreSQL doit être activé pour les charger ; il reste désactivé par défaut.
- GraphQL garde un schéma statique de santé. La génération de schéma dynamique est exclue.
- Les connexions PostgreSQL/Redis sont facultatives au démarrage. BullMQ n’enregistre aucun workflow.
- La migration initiale est explicite et forward-only ; elle n’est pas exécutée au démarrage de l’API.

Les décisions détaillées figurent dans [METADATA_ENGINE_ARCHITECTURE_DECISIONS.md](../decisions/METADATA_ENGINE_ARCHITECTURE_DECISIONS.md) et les frontières sont décrites dans [INITIAL_ARCHITECTURE.md](INITIAL_ARCHITECTURE.md).

## 5. Différences par rapport à Twenty

L’audit a été fait en lecture seule sur le checkout local `solvia_fork/twenty`, principalement dans `packages/twenty-server` et `packages/twenty-server/src/engine/metadata-modules`. Il a observé 101 répertoires de modules metadata et 3 042 fichiers TypeScript, dont de nombreux domaines propres à l’application Twenty.

Solvia conserve le scoping workspace, les identifiants stables, les validations avant écriture, les transactions et l’invalidation/version comme concepts. Elle omet les fonctionnalités CRM, l’orchestration à base de flat entities, les migrations de schémas de données par workspace, les maps/cache Redis, la génération dynamique GraphQL et le graphe applicatif de side-effects. Les relations Solvia sont une définition distincte ; dans le checkout audité de Twenty, elles sont portées par les champs metadata.

Les détails de code examiné et de conception sont dans [l’audit Twenty](metadata-engine/TWENTY_METADATA_ENGINE_AUDIT.md) et le [rapport Metadata Engine](metadata-engine/METADATA_ENGINE_IMPLEMENTATION_REPORT.md).

## 6. Commandes

~~~sh
corepack yarn install --immutable
corepack yarn start:api
corepack yarn start:worker
docker compose -f docker/docker-compose.yml up -d
corepack yarn db:migrate
corepack yarn test
corepack yarn lint
corepack yarn build
corepack yarn nx graph
~~~

Les routes de santé sont `GET /health`, `GET /v1/health` et `POST /graphql`. La configuration metadata, les tests PostgreSQL et le benchmark sont décrits dans le [README](../../README.md).

## 7. Validations réellement exécutées

Les dernières validations ont utilisé directement Node.js 26.13.1 et Yarn 4.18.1.

- `yarn install --immutable` : réussi.
- Build Nx sans cache : 9/9 projets réussis.
- Tests Nx sans cache : 7 suites, 28 tests réussis. La suite PostgreSQL a utilisé un cluster PostgreSQL 17 temporaire.
- Lint et format Nx sans cache : 9/9 projets réussis.
- API compilée démarrée sous Node 26 : `GET /health` a renvoyé `ok` et la query `/graphql` a renvoyé `ok`, sans erreur.
- Tests REST metadata : contrôleur et délégation vers le Metadata Engine réussis.
- PostgreSQL : migration et 6 tests d’intégration réussis, dont transactions atomiques, course de création, isolation workspace et versions concurrentes.
- Migration CLI et API metadata avec PostgreSQL : migration appliquée, objet/champ créés puis relus par REST, nom dupliqué rejeté avec HTTP 409.
- Benchmark local : 6 scénarios exécutés ; mesures et contexte dans [METADATA_ENGINE_PERFORMANCE.md](metadata-engine/METADATA_ENGINE_PERFORMANCE.md).
- Graphe Nx : 9 projets, aucun cycle de dépendance.
- `docker compose -f docker/docker-compose.yml config` : configuration valide. Les conteneurs n’ont pas été démarrés.

## 8. Problèmes et limites de l’environnement

- Le Node actif au départ était 24.16.0. Node 26.13.1 a été installé dans le NVM utilisateur puis appelé directement pour les validations. La variable globale `NVM_HOME` de cette machine pointait vers `C:\Node\nvm`, sans `settings.txt`; elle n’a pas été modifiée et le Node système n’a pas été remplacé.
- `pg_ctl` ne pouvait pas créer de jeton restreint dans la sandbox Windows. Le serveur PostgreSQL temporaire a démarré directement et les tests ainsi que le benchmark ont réussi ; leurs clusters ont été arrêtés puis supprimés.
- Compose a affiché un avertissement d’accès à `C:\Users\Jean Ilunga\.docker\config.json`. Sa syntaxe a été validée, mais le démon Docker n’était pas disponible pour démarrer PostgreSQL 16 et Redis 7.
- La migration metadata est volontairement non réversible via `down()` pour éviter une suppression accidentelle des définitions ; toute stratégie de rollback nécessite une migration revue et une sauvegarde.

## 9. Éléments reportés

- Création/migration des tables de données métier à partir des définitions et moteur d’enregistrements.
- Permissions métier et authentification. Les routes metadata exigent en production un principal workspace de confiance fourni par l’application hôte ; le header de développement est limité à la boucle locale.
- Exposition metadata en GraphQL et génération de schéma GraphQL dynamique.
- Cache local/Redis, événements durables et outbox.
- Workflows et jobs BullMQ, SDK/exporters OpenTelemetry et activation OpenAPI après vérification de compatibilité.
