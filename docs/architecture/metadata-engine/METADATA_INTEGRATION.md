# Intégration dans Solvia Core

## Dépendances Nx

`@solvia/metadata-engine` dépend des types et d’aucun adaptateur. `@solvia/database` dépend du port et le réalise via TypeORM. `@solvia/rest` dépend des cas d’utilisation et les expose sous `/v1/metadata`. `apps/solvia-api` compose l’adaptateur PostgreSQL seulement lorsque `DATABASE_ENABLED=true`.

```text
apps/solvia-api
  ├── @solvia/rest ──> @solvia/metadata-engine
  └── @solvia/database ──> @solvia/metadata-engine ──> PostgreSQL
```

Les resolvers GraphQL ne contiennent pas de logique Metadata Engine et aucun schéma GraphQL dynamique n’est généré. Le REST initial est la surface de gestion et de validation.

## Endpoints

La base des chemins est `/v1/metadata/workspaces/:workspaceId` :

- `GET/POST /objects`, `GET/PATCH/DELETE /objects/:objectId`
- `GET/POST /objects/:objectId/fields`, `PATCH/DELETE /objects/:objectId/fields/:fieldId`
- `GET/POST /objects/:objectId/relations`, `PATCH/DELETE /objects/:objectId/relations/:relationId`

Les créations/updates renvoient les définitions avec leur `version`. Les mutations requièrent `expectedVersion`; une version périmée renvoie un conflit. Les listes d’objets sont paginées. Les routes ne permettent pas de créer directement de métadonnées `system`.

## Désactivation sans PostgreSQL

Si `DATABASE_ENABLED=false`, la composition n’importe pas les repositories ni les routes de métadonnées ; l’API et son endpoint de santé continuent de démarrer. Quand la base est activée, une migration explicite crée les tables internes. `synchronize` reste désactivé.

## Consommateurs futurs

Le Record Engine et le Query Engine dépendront des contrats de lecture dans `@solvia/metadata-engine`. Le Migration Engine consommera les changements de révision pour préparer les transformations physiques. Le moteur d’autorisation fournit le workspace fiable et décide des droits. L’Event Engine peut utiliser une outbox quand un consommateur durable est défini. Ces moteurs ne sont pas créés par cette intégration.


## Scope HTTP et garde-fous des tests

Chaque route metadata exige un principal workspace de confiance correspondant au chemin, ou le sélecteur loopback réservé au développement. Ce sélecteur refuse les en-têtes d’adresse transférée. L’API ne fournit pas le fournisseur d’identité ; sans lui, les requêtes de production échouent fermées et les routes ne sont pas prêtes pour une exposition publique.

Les tests d’intégration PostgreSQL exigent `METADATA_TEST_DATABASE_URL` vers la base locale exacte `solvia_metadata_test`. Le benchmark utilise la base locale distincte `solvia_metadata_benchmark_test`. Les paramètres d’URL qui pourraient remplacer l’hôte sont refusés afin d’empêcher le routage d’une connexion de test vers une cible distante.
