# Rapport d’implémentation du Metadata Engine

Date : 19 décembre 2026

## 1. Résultat

Le premier Metadata Engine de Solvia est implémenté et validé. Il permet de créer, lire, modifier et supprimer les définitions d’objets, de champs et de relations, avec scope workspace, validation d’entrées, distinction system/custom et contrôle de concurrence.

Le moteur enregistre des définitions logiques. Il ne construit pas de tables de données métier, ne persiste pas d’enregistrements dynamiques et n’implémente pas les permissions métier, les workflows ou les fonctionnalités CRM.

## 2. Éléments créés

- Audit détaillé en lecture seule du checkout Twenty local : [TWENTY_METADATA_ENGINE_AUDIT.md](./TWENTY_METADATA_ENGINE_AUDIT.md).
- Package `@solvia/metadata-engine` : schémas Zod stricts, types, erreurs métier, validations de contraintes, cas d’usage et port `MetadataRepository`.
- Package `@solvia/database` : entités TypeORM pour objets/champs/relations, adaptateur PostgreSQL, migration `solvia_metadata` et source de données de migration.
- API REST metadata versionnée sous `/v1/metadata/workspaces/:workspaceId`, utilisant le Metadata Engine.
- Activation de la persistance metadata uniquement lorsque `DATABASE_ENABLED=true`; l’API de santé et GraphQL démarrent sans PostgreSQL ni Redis.
- Tests unitaires du domaine, tests du contrôleur REST et tests d’intégration PostgreSQL.
- Benchmark reproductible du repository avec percentile p50/p95.
- Documentation du domaine, cycle de vie, persistance, sécurité, intégration, performances, décisions et écarts par rapport à Twenty.

## 3. Structure concernée

~~~text
apps/
├── solvia-api/                # composition conditionnelle et bootstrap NestJS
└── solvia-worker/             # contexte des futurs traitements asynchrones
packages/
├── metadata-engine/           # règles métier, validations, cas d’usage et port
├── database/
│   ├── src/metadata/          # entités, repository TypeORM et benchmark
│   └── src/migrations/        # migration du catalogue de métadonnées
├── rest/src/metadata/         # contrôleur et contrôle du scope workspace
├── core/                      # service de santé indépendant
├── graphql/                   # schéma statique de santé
├── infrastructure/            # Redis, BullMQ et OpenTelemetry API
└── shared/                    # validation Zod de l’environnement
docs/
├── architecture/metadata-engine/
└── decisions/METADATA_ENGINE_ARCHITECTURE_DECISIONS.md
~~~

## 4. Technologies et versions

Les versions sont prises dans les manifests et le `yarn.lock` du checkout Twenty analysé ; elles ne sont pas mises à jour indépendamment.

| Composant | Version |
| --- | --- |
| Node.js testé | 26.13.1 (`.nvmrc` Twenty), plage `^26.5.1` |
| Yarn | 4.18.1 |
| Nx | 24.0.6 |
| TypeScript | 5.9.3 |
| NestJS common/core/platform-express | 12.3.0 |
| NestJS GraphQL / Yoga / adaptateur Yoga Nest | 14.1.0 / 5.24.6 / 4.0.4 |
| TypeORM / `@nestjs/typeorm` / pg | 0.3.31 / 12.0.2 / 8.12.0 |
| Zod | 4.6.7 |
| Jest / Supertest | 29.7.0 / 6.3.4 |
| Oxlint / Oxfmt | 1.53.0 / 0.72.0 |
| PostgreSQL du test local | 17 ; Compose cible PostgreSQL 16 |

Redis 7 et BullMQ 5.78.0 restent dans la stack d’infrastructure, mais le Metadata Engine ne les requiert pas.

## 5. Organisation et flux

Les règles sont dans `@solvia/metadata-engine` et ne connaissent ni NestJS, ni SQL, ni les protocoles d’API. `MetadataRepository` forme la frontière de persistance. L’adaptateur TypeORM dans `@solvia/database` stocke les définitions dans trois tables relationnelles du schéma PostgreSQL `solvia_metadata`; JSONB ne contient que les contraintes typées des champs.

Le contrôleur REST transforme HTTP en appels au moteur et convertit ses erreurs en réponses HTTP. Il ne porte pas de règle métier. GraphQL conserve un schéma statique de santé et ne publie pas les métadonnées.

Les modifications d’un objet ou de ses enfants sont transactionnelles. Les lignes parent sont verrouillées, les relations verrouillent leurs objets par ordre d’identifiant, les versions changent à chaque écriture et `expectedVersion` rejette une révision périmée. Les contraintes SQL protègent également les noms, clés étrangères, origines et scopes workspace. Les listes chargent les enfants par groupe au lieu d’exécuter un N+1.

Les définitions système ont un identifiant universel stable et sont protégées contre les mutations client. Les champs système ne peuvent appartenir qu’à un objet système ; les relations système ne relient que des objets système.

La migration est lancée explicitement par `corepack yarn db:migrate`, jamais par le bootstrap de l’API. Le module metadata et ses routes ne sont ajoutés que lorsque la base est activée.

## 6. Référence à Twenty et différences

L’audit porte sur le dépôt local `solvia_fork/twenty` sans y apporter de modification. `packages/twenty-server/src/engine/metadata-modules` contient 101 répertoires de modules et 3 042 fichiers TypeScript, dont une grande partie concerne les domaines produit de Twenty.

Solvia reprend les idées de scope workspace, d’identifiants internes et universels, de validation avant écriture, de contraintes relationnelles, de transactions, de mises à jour versionnées et de lectures batchées. Dans le checkout audité, Twenty représente une relation via les metadata d’un champ ; Solvia utilise une définition `MetadataRelation` dédiée.

Solvia ne copie pas les modules CRM, les flat entities et leur pipeline de side-effects, la génération de tables physiques, les migrations de schémas par workspace, les maps de cache Redis, le système de permissions Twenty ou la génération GraphQL dynamique. L’audit et le détail comparatif sont dans [TWENTY_METADATA_ENGINE_AUDIT.md](./TWENTY_METADATA_ENGINE_AUDIT.md).

## 7. Commandes d’usage

~~~sh
corepack yarn install --immutable
docker compose -f docker/docker-compose.yml up -d
~~~

Dans `.env`, fournir une URL et activer `DATABASE_ENABLED=true`, puis appliquer la migration et démarrer l’API :

~~~sh
corepack yarn db:migrate
corepack yarn start:api
~~~

Pour les tests d’intégration et le benchmark, utiliser une base dédiée dont le nom comprend `test`, via `METADATA_TEST_DATABASE_URL` :

~~~sh
corepack yarn nx run database:test
corepack yarn db:metadata:benchmark
~~~

En développement, la garde REST accepte un `x-solvia-dev-workspace` correspondant au chemin uniquement depuis une adresse loopback. En production, l’application hôte doit établir `request.workspacePrincipal.workspaceId`; l’UUID fourni dans l’URL n’est pas une autorisation.

## 8. Validation réellement exécutée

Toutes les vérifications finales ci-dessous ont tourné avec Node.js 26.13.1 et Yarn 4.18.1.

| Vérification | Résultat observé |
| --- | --- |
| `yarn install --immutable` | Réussi |
| Build Nx sans cache | 9 projets sur 9 réussis |
| Tests Nx sans cache | 7 suites, 28 tests réussis |
| Dont PostgreSQL | 6 tests d’intégration réussis sur PostgreSQL 17 temporaire |
| Lint et format Nx sans cache | 9 projets sur 9 réussis |
| Démarrage réel de l’API compilée | Réussi sans PostgreSQL/Redis activés |
| `GET /health` | `status: ok` |
| `POST /graphql` avec `{ health { status timestamp } }` | `status: ok`, aucune erreur GraphQL |
| Migration CLI + API metadata avec PostgreSQL | Migration Nx exécutée ; création/lecture d’objet et champ réussie ; nom dupliqué rejeté avec HTTP 409 |
| Graphe Nx | 9 projets, aucun cycle détecté |
| Docker Compose `config` | Syntaxe et configuration résolues |

Les six scénarios du benchmark local utilisent 50 objets, 250 champs et 25 relations. Les p50/p95 sont documentés dans [METADATA_ENGINE_PERFORMANCE.md](./METADATA_ENGINE_PERFORMANCE.md). Ils constituent une mesure locale, pas un objectif de production.

## 9. Problèmes rencontrés

- Le Node du PATH était 24.16.0 et la variable `NVM_HOME` existante pointait vers un dossier sans `settings.txt`. Node 26.13.1 a été installé sous le NVM utilisateur en utilisant le bon chemin et les commandes de validation ont invoqué directement ce binaire. Le Node système n’a pas été remplacé.
- `pg_ctl` n’a pas pu créer de jeton restreint dans la sandbox. `postgres.exe` démarré directement a permis les tests et le benchmark sur des clusters temporaires, arrêtés puis supprimés.
- L’accès à `C:\Users\Jean Ilunga\.docker\config.json` a produit un avertissement du client Compose et le démon Docker n’était pas disponible. Seule la configuration Compose a été validée ; les conteneurs PostgreSQL 16 et Redis 7 n’ont pas été démarrés.
- La migration `down()` refuse volontairement de supprimer les métadonnées. Une marche arrière nécessite une procédure de sauvegarde et une migration explicitement revue.

## 10. Éléments à implémenter ensuite

- Fournisseur d’authentification et autorisations métier ; sans principal workspace de confiance fourni par l’hôte, l’API metadata doit rester non publiée.
- Record Engine et tables de données dynamiques ; migrations physiques et évolution sans perte des enregistrements.
- Exposition GraphQL des définitions, si nécessaire, sans génération dynamique prématurée.
- Outbox et événements durables pour les consommateurs futurs.
- Cache uniquement si les mesures sur une charge représentative le justifient.
- Jobs métier BullMQ, SDK/exporters OpenTelemetry et génération OpenAPI après validation de compatibilité.

## Audit de durcissement complémentaire

Le code du Metadata Engine a fait l’objet d’un audit contradictoire et de tests PostgreSQL de concurrence, d’isolation workspace et d’intégrité. Les défauts reproduits, corrections, résultats et limites restantes sont détaillés dans [METADATA_ENGINE_HARDENING_REPORT.md](docs/architecture/metadata-engine/METADATA_ENGINE_HARDENING_REPORT.md). Les suites unitaires et d’intégration PostgreSQL ne nécessitent pas Redis.
