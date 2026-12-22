# Solvia Core

Solvia Core est le socle technique d’un moteur logiciel modulaire. Ce dépôt pose les frontières entre le cœur indépendant du framework, les interfaces d’API et les adaptateurs d’infrastructure. Il inclut un premier Metadata Engine pour les définitions d’objets, de champs et de relations, sans moteur d’enregistrements ni logique métier applicative.

## Prérequis

- Node.js 26.13.1, conforme au checkout Twenty local (.nvmrc 26.13.1, plage déclarée ^26.5.1).
- Corepack et Yarn 4.18.1.
- Docker Compose v2 est facultatif et sert uniquement aux services locaux.

Depuis la racine du dépôt, afficher la version Yarn avec :

~~~sh
corepack yarn --version
~~~

## Installation

~~~sh
corepack yarn install
~~~

## Configuration

Copier .env.example vers .env. Les valeurs par défaut permettent de démarrer sans PostgreSQL ni Redis.

Variables principales :

| Variable | Valeur locale | Rôle |
| --- | --- | --- |
| NODE_ENV | development | Environnement d’exécution |
| PORT | 3000 | Port HTTP de l’API |
| LOG_LEVEL | log | Niveau des logs NestJS |
| DATABASE_ENABLED | false | Active le module TypeORM |
| DATABASE_URL | URL PostgreSQL locale | Connexion PostgreSQL, requise si la base est activée |
| REDIS_ENABLED | false | Active la connexion Redis du worker |
| REDIS_URL | URL Redis locale | Connexion Redis, requise si Redis est activé |

La configuration est validée au démarrage par Zod. Une valeur invalide arrête l’application avec le nom de la variable et la cause.

## Développement

Démarrer l’API :

~~~sh
corepack yarn start:api
~~~

Démarrer le worker :

~~~sh
corepack yarn start:worker
~~~

Vérifier les interfaces :

- REST neutre : **GET /health**
- REST versionnée : **GET /v1/health**
- GraphQL Yoga : **POST /graphql** avec la query **{ health { status service timestamp } }**

Le worker démarre sans Redis lorsque REDIS_ENABLED=false. Aucun workflow métier n’est enregistré pour le moment.

## PostgreSQL et Redis

Démarrer les services de développement :

~~~sh
docker compose -f docker/docker-compose.yml up -d
~~~

Les données sont conservées dans les volumes postgres-data et redis-data. Activer ensuite les connexions nécessaires dans .env :

~~~dotenv
DATABASE_ENABLED=true
REDIS_ENABLED=true
~~~

Arrêter les services sans supprimer les volumes :

~~~sh
docker compose -f docker/docker-compose.yml down
~~~

## Tests, qualité et build

~~~sh
corepack yarn test
corepack yarn lint
corepack yarn build
corepack yarn nx show projects
corepack yarn nx graph
~~~

Les tests unitaires et HTTP n’exigent pas PostgreSQL ou Redis.

## Metadata Engine

`@solvia/metadata-engine` gère les définitions d’objets, champs et relations sans dépendre de NestJS ou TypeORM. PostgreSQL est requis pour ses routes REST ; Redis ne l’est pas.

1. Démarrer PostgreSQL avec Docker Compose.
2. Dans `.env`, définir `DATABASE_ENABLED=true` et `DATABASE_URL=postgresql://solvia:solvia@localhost:5432/solvia`.
3. Appliquer les migrations internes avec `corepack yarn db:migrate`.
4. Démarrer l’API avec `corepack yarn start:api`.

Les routes versionnées sont `GET/POST /v1/metadata/workspaces/:workspaceId/objects`, `GET/PATCH/DELETE /v1/metadata/workspaces/:workspaceId/objects/:objectId`, ainsi que les routes `/fields` et `/relations` sous un objet. Les mises à jour et suppressions requièrent `?expectedVersion=<version>`.

En mode `development`, les appels locaux utilisent l’en-tête `x-solvia-dev-workspace` avec le même UUID que le chemin. En production, un principal workspace de confiance (`request.workspacePrincipal`) doit être fourni par l’authentification de l’hôte ; les routes échouent fermées en son absence. L’UUID du chemin seul n’autorise pas l’accès. L’authentification et les permissions métier ne sont pas encore implémentées dans Solvia.

Les types de champ initiaux sont `TEXT`, `NUMBER`, `BOOLEAN`, `DATE`, `DATETIME`, `UUID`, `JSON` et `ENUM`. Les relations sont des définitions séparées. Les définitions système sont réservées aux providers internes. Le moteur ne crée pas de tables d’enregistrements dynamiques.

Les tests PostgreSQL optionnels et le benchmark utilisent `METADATA_TEST_DATABASE_URL` vers une base dédiée dont le nom est exactement `solvia_metadata_test`; le benchmark utilise `solvia_metadata_benchmark_test`. Exécuter `corepack yarn nx run database:test` pour les tests d’intégration et `corepack yarn db:metadata:benchmark` pour mesurer les lectures et écritures. Un premier résultat local reproductible est consigné dans `docs/architecture/metadata-engine/METADATA_ENGINE_PERFORMANCE.md`.

## Organisation

- apps/solvia-api : composition NestJS, REST, GraphQL Yoga et gestion globale des erreurs.
- apps/solvia-worker : contexte NestJS dédié aux traitements asynchrones.
- packages/core : cas d’usage et types métier sans NestJS ou adaptateur de stockage.
- packages/metadata-engine : domaine, validation, cas d’utilisation et port de persistance des définitions métier.
- packages/rest et packages/graphql : adaptateurs des interfaces HTTP.
- packages/database : configuration TypeORM et frontières PostgreSQL.
- packages/database/metadata : adaptateur PostgreSQL, entités et migrations internes du Metadata Engine.
- packages/infrastructure : Redis, BullMQ et point d’entrée OpenTelemetry.
- packages/shared : validation Zod des variables d’environnement.
- docs/architecture et docs/decisions : architecture et décisions initiales.
- docker : services locaux PostgreSQL et Redis.

L’architecture détaillée se trouve dans docs/architecture/INITIAL_ARCHITECTURE.md. Les différences avec le checkout Twenty et les versions choisies sont détaillées dans docs/decisions/TECH_STACK_DECISIONS.md.

L’audit de Twenty, les décisions et les détails de conception du Metadata Engine sont dans `docs/architecture/metadata-engine/` et `docs/decisions/METADATA_ENGINE_ARCHITECTURE_DECISIONS.md`.

La génération OpenAPI est laissée prête à être ajoutée au module REST après validation d’une version de @nestjs/swagger compatible avec la version NestJS retenue. Le checkout Twenty examiné n’utilise pas ce package dans son serveur ; il n’est donc pas ajouté sans validation locale.
