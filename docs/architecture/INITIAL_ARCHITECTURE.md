# Architecture initiale de Solvia Core

## Intention

Solvia Core est un monolithe modulaire. Le Metadata Engine gère des définitions de métadonnées sans créer de tables de données dynamiques. Aucun workflow ni système de permissions métier n’est inclus.

## Organisation

| Répertoire | Responsabilité |
| --- | --- |
| apps/solvia-api | Composition NestJS, démarrage HTTP, versionnement REST, GraphQL Yoga, journalisation et filtre d’erreurs |
| apps/solvia-worker | Processus NestJS séparé pour les traitements asynchrones futurs ; aucun workflow n’est enregistré |
| packages/core | Service de santé et types de résultat indépendants de NestJS, HTTP et TypeORM |
| packages/metadata-engine | Domaine, validation, cas d’utilisation et port de persistance des définitions métier |
| packages/rest | Contrôleurs REST de santé et de métadonnées ; les routes metadata délèguent au Metadata Engine |
| packages/graphql | Resolver et type de résultat GraphQL, consommant le même service du Core |
| packages/database | Entités du catalogue de métadonnées, adaptateur TypeORM/PostgreSQL et migration initiale ; connexion activée sur configuration |
| packages/infrastructure | Connexion Redis, fabrique BullMQ et accès à l’API OpenTelemetry |
| packages/shared | Schéma Zod et validation partagée de l’environnement |
| docs/architecture | Architecture et rapports d’initialisation |
| docs/decisions | Choix de stack documentés |
| docker | PostgreSQL et Redis de développement avec volumes et healthchecks |

## Frontières et flux

~~~text
REST /health ─┐
              ├──> HealthService (@solvia/core)
GraphQL Yoga ─┘

API ──> DatabaseModule ──> TypeORM ──> PostgreSQL (optionnel)
Worker ──> infrastructure ──> ioredis / BullMQ ──> Redis (optionnel)
Applications ──> parseEnvironment ──> Zod (@solvia/shared)
REST metadata ──> MetadataEngine ──> MetadataRepository ──> TypeORM/PostgreSQL
~~~

Le Core et le Metadata Engine n’importent aucun framework, pilote SQL, client Redis ou bibliothèque GraphQL. NestJS compose les adaptateurs au démarrage. Le contrôleur REST et le resolver GraphQL invoquent la même classe HealthService, sans logique de réponse dupliquée. Les règles des définitions restent dans `@solvia/metadata-engine`; PostgreSQL est accessible par le port du repository.

`packages/database` stocke les définitions dans trois tables du schéma `solvia_metadata`. Il ne crée aucune connexion lorsque `DATABASE_ENABLED=false`. Le worker ne crée sa connexion Redis que si `REDIS_ENABLED=true` ; les connexions sont terminées lors de l’arrêt du processus.

BullMQ est préparé par createQueue, mais aucune file métier n’est instanciée. Le tracer OpenTelemetry utilise l’API standard et reste un no-op tant qu’aucun SDK ou exporter n’est configuré.

## API

Le contrôleur de santé répond sur `/health` et `/v1/health`. Les routes de métadonnées sont versionnées sous `/v1/metadata/workspaces/:workspaceId`. L’endpoint GraphQL Yoga est `/graphql`, avec une seule query de santé.

Le checkout Twenty utilise GraphQL Yoga avec `@nestjs/graphql`. Solvia reprend cette intégration statique, sans génération dynamique de schéma. Le schéma de départ ne contient que le résultat de santé ; il n’expose pas encore les métadonnées en GraphQL.

Les routes REST et leurs DTO constituent la frontière pour une future documentation OpenAPI. @nestjs/swagger n’est pas une dépendance du serveur Twenty analysé ; sa compatibilité avec NestJS 12 devra être vérifiée au moment d’activer la génération OpenAPI.

## Configuration, erreurs et logs

Le processus charge .env, valide une seule configuration Zod, puis la passe au module NestJS. Les connexions externes sont explicites et désactivées par défaut. Une variable invalide ou manquante lorsque son intégration est activée arrête le démarrage et affiche son nom.

NestJS ConsoleLogger utilise le niveau LOG_LEVEL. Le filtre global convertit les erreurs HTTP en réponses structurées et journalise les erreurs serveur avec leur pile. Les messages internes 5xx ne sont pas renvoyés aux clients.

## Décisions initiales

- Monolithe modulaire Nx avec les applications API et worker dans apps/.
- Les packages sont des workspaces Yarn nommés @solvia/*, avec des cibles Nx de build et de test.
- TypeScript strict, Jest, Supertest, Oxlint et Oxfmt.
- TypeORM, PostgreSQL, Redis et BullMQ sont des adaptateurs ; leurs services externes ne sont pas des prérequis pour le démarrage par défaut.
- Les migrations TypeORM du catalogue sont explicites et exécutées par `yarn db:migrate`; elles ne sont pas appliquées au démarrage de l’API. Aucune migration de tables de données dynamiques n’est créée.
- L’API OpenTelemetry est présente sans SDK ni exporter externe obligatoire.

## Éléments reportés

- Génération et migration de tables de données à partir des métadonnées, ainsi que les permissions métier.
- Workflows, jobs BullMQ et stratégie de retry métier.
- Entités TypeORM et migrations métier.
- Génération OpenAPI, après validation de la version @nestjs/swagger avec NestJS 12.
- SDK OpenTelemetry, exporters, collecte et backend d’observabilité.
- Authentification, persistance de l’état de santé et orchestration de services externes.
