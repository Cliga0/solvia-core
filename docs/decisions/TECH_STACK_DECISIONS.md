# Décisions de stack technique

Les versions ci-dessous proviennent des manifests Twenty et des résolutions du yarn.lock examinés dans le checkout local solvia_fork/twenty. Les versions des dépendances de Solvia sont épinglées pour éviter qu’une réinstallation sélectionne silencieusement une autre version.

| Domaine | Version retenue | Référence locale et décision |
| --- | --- | --- |
| Node.js | 26.13.1 ; plage ^26.5.1 | .nvmrc et engines.node du Twenty local |
| Yarn | 4.18.1 | packageManager et .yarn/releases du checkout |
| Nx / @nx/jest | 24.0.6 | Résolution exacte du lockfile |
| TypeScript | 5.9.3 | Déclaré ^5.9.3 par Twenty, résolu à 5.9.3 |
| NestJS common/core/platform-express | 12.3.0 | Versions déclarées dans packages/twenty-server |
| NestJS CLI / schematics | 12.0.10 | Résolution des plages Twenty ^12.0.10 |
| NestJS GraphQL | 14.1.0 | Version amont utilisée par Twenty ; patch de schéma Twenty omis |
| @graphql-yoga/nestjs | 4.0.4 | Intégration utilisée par twenty-server |
| GraphQL Yoga / GraphQL | 5.24.6 / 16.14.2 | Versions exactes de twenty-server |
| TypeORM / @nestjs/typeorm / pg | 0.3.31 / 12.0.2 / 8.12.0 | Versions locales exactes ; patch TypeORM Twenty omis |
| ioredis / BullMQ | 5.10.1 / 5.78.0 | Versions exactes locales et utilisées par Twenty |
| Zod | 4.6.7 | Résolution du lockfile pour la plage Twenty ^4.6.6 |
| Jest / ts-jest | 29.7.0 / 29.2.4 | Résolutions du lockfile Twenty |
| Supertest / types | 6.3.4 / 2.0.16 | Résolutions du lockfile Twenty |
| Oxlint / Oxfmt | 1.53.0 / 0.72.0 | Oxlint résolu depuis ^1.51.0 ; Oxfmt épinglé dans Twenty |
| OpenTelemetry API | 1.9.1 | Résolution du lockfile Twenty ; aucun SDK/exporter ajouté |
| PostgreSQL / Redis Docker | 16 / 7 | Images du Compose de développement Twenty |

## Choix et différences par rapport à Twenty

- **Périmètre réduit.** Le monorepo reprend Nx, Yarn workspaces, NestJS, GraphQL Yoga et les outils de qualité. Les modules CRM, les nombreux connecteurs et les packages propres à Twenty ne sont pas copiés.
- **Node.** Solvia reprend le Node réellement déclaré par le checkout local. Le poste exposait Node 24.16.0 par défaut ; Node 26.13.1 a été installé dans le NVM utilisateur et les validations finales ont invoqué directement cette version. La variable globale `NVM_HOME` du poste pointe encore vers un dossier différent de celui qui contient `settings.txt`.
- **NestJS GraphQL.** Twenty référence @nestjs/graphql 14.1.0 avec un patch local qui ajoute des scopes de schéma et traite sa génération multi-schéma. Solvia a un schéma statique unique ; le patch métier n’est pas requis. L’intégration Yoga est conservée.
- **TypeORM.** Twenty référence 0.3.31 avec un patch qui ajuste PickKeysByType et les résultats de suppressions. Solvia utilise la version amont sans patch ; son repository metadata cible des tables dédiées et ne dépend pas des tables dynamiques de Twenty.
- **Configuration.** Twenty utilise @nestjs/config parmi ses dépendances serveur. Solvia valide directement l’environnement partagé avec Zod avant la création du module NestJS, afin de transmettre une configuration parsée unique aux adaptateurs.
- **Lint et format.** Le serveur Twenty active Oxlint/Oxfmt et n’a pas ESLint dans son manifest serveur. Solvia reprend Oxlint/Oxfmt, avec un petit jeu de règles local et sans plugin de règles CRM.
- **OpenAPI.** Le serveur Twenty analysé ne déclare pas @nestjs/swagger. Solvia garde un contrôleur versionné et les types REST prêts à être documentés, mais ne rajoute pas Swagger avant validation de sa compatibilité avec NestJS 12.
- **Infrastructure facultative.** Compose conserve PostgreSQL et Redis proches des images de développement Twenty. L’API et le worker peuvent démarrer avec les deux intégrations désactivées.
- **Observabilité.** Seule l’API @opentelemetry/api est ajoutée. Le SDK, les exporters et les services externes restent reportés.

## Validation des compatibilités

La compatibilité opérationnelle du Metadata Engine et les commandes/tests réellement exécutés sont consignés dans `docs/architecture/metadata-engine/METADATA_ENGINE_IMPLEMENTATION_REPORT.md`.

## Décisions du Metadata Engine

Le domaine est isolé dans `@solvia/metadata-engine`, l’adaptateur TypeORM dans `@solvia/database` et les routes versionnées dans `@solvia/rest`. Les trois tables internes sont relationnelles dans le schéma `solvia_metadata`; JSONB ne sert qu’aux contraintes typées des champs. Solvia garde le workspace comme scope sans considérer son UUID comme une autorisation. Les révisions optimistes et verrous transactionnels protègent les writes. Le cache Redis, l’outbox, la publication draft/published et les migrations physiques de données sont reportés. Le détail et les compromis sont dans `docs/decisions/METADATA_ENGINE_ARCHITECTURE_DECISIONS.md`.
