# Audit du Metadata Engine de Twenty

## Périmètre observé

Audit réalisé en lecture seule sur le checkout local `solvia_fork/twenty`, en particulier `packages/twenty-server/src/engine/metadata-modules`. Le catalogue contient 101 répertoires de modules et 3 042 fichiers TypeScript, y compris des métadonnées applicatives comme les vues, rôles, workflows, intégrations et composants IA. Le noyau de schéma a été suivi dans les modules objet, champ, index, entités plates, cache de workspace, side-effects et migrations.

Le dépôt de référence n’a pas été modifié. Les conventions locales sont décrites dans `AGENTS.md` et `CLAUDE.md` à sa racine.

## Carte des modules

`metadata-engine.module.ts` compose un grand ensemble de modules NestJS. Le domaine structurel est principalement porté par :

| Module | Rôle constaté |
| --- | --- |
| `object-metadata` | Définitions d’objets, endpoints REST et GraphQL, orchestration des créations, mises à jour et suppressions |
| `field-metadata` | Champs, options, valeurs par défaut, types, références de relation et endpoints |
| `field-metadata-option` | Options de champs, notamment les options enum |
| `index-metadata` | Index définis à partir d’un ou plusieurs champs |
| `flat-object-metadata`, `flat-field-metadata`, `flat-index-metadata` | Projection aplatie utilisée par la validation, les migrations et les consommateurs |
| `flat-entity` | Types et maps génériques par nom de métadonnée, identifiant et identifiant universel |
| `metadata-side-effect` | Expansion des changements en opérations dépendantes et règles de suppression |
| `workspace-metadata-version` | Version de schéma et invalidation des lecteurs de métadonnées |
| `validation-rule`, `search-field-metadata`, `related-record-path` | Mécanismes qui consomment les objets et champs |

Les 101 répertoires comprennent aussi de nombreux domaines produits. Ce regroupement permet à Twenty de traiter plusieurs ressources configurables dans un même pipeline, mais couple fortement ce pipeline aux besoins de son application.

## Modèle stocké

- `ObjectMetadataEntity` et `FieldMetadataEntity` héritent de `SyncableEntity`, qui ajoute `workspaceId`, `universalIdentifier` et `applicationId`. Les identifiants SQL sont des UUID internes générés par PostgreSQL/TypeORM.
- Un objet stocke des noms techniques singulier et pluriel, des labels, des indicateurs système/actif/distant, des propriétés UI et des liens vers les champs, index, vues, permissions et d’autres ressources.
- Un champ référence son objet et stocke un type, un nom, un label, une valeur par défaut, des options/settings JSONB, des indicateurs et des références vers les champs ou objets cibles.
- Il n’existe pas de table `RelationMetadata` dans ce checkout. Les relations sont des champs `RELATION` ou `MORPH_RELATION`, liés par `relationTargetObjectMetadataId`, parfois `relationTargetFieldMetadataId`/`morphId`, et décrits notamment par les settings de champ. Les types de relation distinguent le côté qui porte la clé et le côté inverse.
- Les index sont des entités distinctes (`IndexMetadataEntity`, `IndexFieldMetadataEntity`), avec unicité par workspace/objet/nom, ordre des colonnes et validation des types de champ.
- Les métadonnées standards et applicatives s’appuient sur les identifiants universels stables et `applicationId`. Les noms techniques et labels restent des propriétés séparées. Les flags `isSystem`, `isActive`, `isRemote` et les règles de writability/UI portent des responsabilités différentes ; un simple booléen « custom » ne suffit pas à exprimer toutes les règles.
- Des contraintes SQL portent l’unicité des noms dans un workspace, les références et quelques invariants de type. Les validations TypeScript vérifient aussi les noms, associations d’objets, types, options, relations et contraintes d’index.

## Cycle de vie constaté

1. Les contrôleurs REST et resolvers GraphQL obtiennent le workspace depuis le contexte d’authentification (`AuthWorkspace`), puis appliquent des guards de permissions.
2. Les DTOs et validateurs contrôlent la forme. Les services transforment les commandes en opérations sur des entités plates et valident les dépendances croisées.
3. `ObjectMetadataService.createOneObject`, `FieldMetadataService.createManyFields` et les mises à jour construisent des lots d’opérations. Une création d’objet inclut les champs initiaux et peut inclure des éléments d’interface système.
4. `WorkspaceMigrationValidateBuildAndRunService` charge les maps nécessaires, développe les side-effects, valide les opérations puis produit une migration de workspace.
5. `WorkspaceMigrationRunnerService` exécute les actions via un `QueryRunner` PostgreSQL dans une transaction. Les handlers écrivent les métadonnées et les structures dynamiques. Les erreurs déclenchent rollback, handlers de compensation et invalidation des caches.
6. Après commit, le runner invalide/recalcule les maps concernées et incrémente la version de métadonnées du workspace quand le schéma change. Le service d’orchestration émet ensuite les événements de métadonnées.
7. Les migrations TypeORM de la base `core` font évoluer le stockage interne. Les `workspaceMigration` et commandes de mise à niveau sont un système séparé qui fait évoluer les schémas de données de chaque workspace. Ces mécanismes ne sont pas interchangeables.
8. Les suppressions et mises à jour déclenchent des handlers de side-effects pour les index, relations, règles, vues et autres références. Une suppression n’est donc pas une simple suppression en cascade d’une ligne.

## Persistance, chargement et performances

- Les métadonnées résident dans le schéma PostgreSQL `core`, partitionnées logiquement par `workspaceId` et souvent par `applicationId`. Les entités déclarent des index sur les colonnes de workspace, noms, objets parents et cibles de relation.
- Les services de lecture utilisent des repositories scoped au workspace. Les lectures d’objets récupèrent d’abord les identifiants SQL puis projettent les résultats depuis les maps plates plutôt que de charger des graphs TypeORM un par un.
- `WorkspaceCacheRowsBatchLoader` agrège les besoins de lignes par entité et groupe les résultats par clés étrangères. Les maps plates sont ensuite indexées par IDs et identifiants universels.
- `WorkspaceCacheService` utilise un cache local borné avec TTL court, un memoizer de promesses, et un stockage Redis partagé contenant données et hashes. Les scripts Lua publient les données si le hash attendu n’a pas changé. Les invalidations sont ciblées par workspace et noms de maps ; des maps dérivées sont aussi recalculées.
- Après une modification de schéma, la version du workspace change, les maps concernées sont invalidées et certaines clés dérivées sont vidées. Le cache n’est pas la source de vérité : les providers relisent PostgreSQL.
- Les opérations multiples sont regroupées en une seule migration lorsque cela réduit les lectures et reconstructions répétées. Certaines mises à jour en lot sont limitées parce qu’elles réécrivent plusieurs tables ou tiennent des verrous longtemps.
- Le code mesure les phases de migration et les actions lentes. Le checkout ne fournit pas de chiffres de benchmark génériques applicables à Solvia ; aucun chiffre de latence n’est déduit de ces mesures instrumentées.

## Événements et synchronisation

Les handlers de migration dérivent des événements `created`, `updated` et `deleted` contenant le nom de métadonnée, l’identifiant et des snapshots/diffs. Le runner ne les publie pas pendant la transaction : `MetadataEventEmitter.emitMetadataEvents` est appelé après le retour du runner, une fois le commit effectué. Les listeners utilisent `EventEmitter2.emitAsync`; les erreurs sont journalisées et la notification est best effort. Il n’y a pas d’outbox dans ce chemin, donc l’émission n’a pas la garantie durable d’un journal transactionnel.

La synchronisation multi-processus passe surtout par les hashes/versions de cache et Redis. Les événements applicatifs locaux ne doivent pas être confondus avec une livraison durable à un bus externe.

## Forces, limites et décisions pour Solvia

| Mécanisme de Twenty | Valeur | Limite/coût | Décision Solvia |
| --- | --- | --- | --- |
| IDs internes et identifiants universels stables | Les noms peuvent évoluer sans casser les références de plateforme | Deux identités à propager et synchroniser | Garder un UUID interne stable ; réserver une clé universelle aux définitions système |
| Workspace-scoped repositories et contraintes SQL | Isolation de requêtes et défense contre les collisions concurrentes | L’isolation métier dépend aussi du contexte d’authentification | Scoper toutes les opérations au workspace et séparer explicitement l’authentification |
| Entités plates et maps par identifiant | Accès rapide et validation transversale efficace | Graphe de types/providers volumineux et lié au catalogue produit | Ajouter une projection seulement si un consommateur ou une mesure le justifie |
| Pipeline de migration avec transaction et side-effects | Cohérence entre métadonnées et structures dépendantes | Pipeline complexe, coûteux et spécifique à la création de tables/champs dynamiques | Conserver les transactions et la validation; reporter la migration de données réelles au Record/Migration Engine |
| Relations encodées par des champs couplés | Le moteur relie directement les relations aux champs physiques et API | Une notion de relation est distribuée entre deux champs et settings | Stocker une relation explicite, puis laisser un futur Record Engine choisir sa représentation |
| Cache local + Redis avec hashes | Lectures répétées rapides et invalidation multi-processus | Opérations de publication/invalidation et cohérence plus difficiles | Ne pas activer Redis pour la première version ; mesurer d’abord le coût des lectures SQL |
| Événements après commit en mémoire | Les abonnés ne voient pas de données avant le commit | Une panne après commit peut perdre une notification | Aucun bus maintenant ; ajouter un outbox transactionnel quand un consommateur durable existe |
| Flags système/actif/writable/UI | Sépare protection et disponibilité | Les propriétés se sont accumulées et certaines sont en transition de migration | Origine système/custom explicite et mutations système non exposées à l’API |

## Fichiers de référence examinés

- `packages/twenty-server/src/engine/metadata-modules/metadata-engine.module.ts`
- `.../object-metadata/object-metadata.entity.ts`, `object-metadata.module.ts`, `object-metadata.service.ts`, resolver et controller
- `.../field-metadata/field-metadata.entity.ts`, module, service, DTOs et validateurs de relations
- `.../index-metadata/index-metadata.entity.ts`, `index-field-metadata.entity.ts`, service et validateurs
- `.../flat-entity/services/workspace-many-or-all-flat-entity-maps-cache.service.ts` et les modules flat object/field/index
- `.../metadata-side-effect` et `.../workspace-metadata-version/services/workspace-metadata-version.service.ts`
- `engine/workspace-manager/workspace-migration/services/workspace-migration-validate-build-and-run-service.ts`
- `engine/workspace-manager/workspace-migration/workspace-migration-runner/services/workspace-migration-runner.service.ts`
- `engine/workspace-cache/services/workspace-cache.service.ts`, batch loader et cache storage
- `engine/subscriptions/metadata-event/metadata-event-emitter.ts`
- `database/typeorm/core/legacy-typeorm-migrations-do-not-add/common/1700140427984-setupMetadataTables.ts` et migrations TypeORM `core`

