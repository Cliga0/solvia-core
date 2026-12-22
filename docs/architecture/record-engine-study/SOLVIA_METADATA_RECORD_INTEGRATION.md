# Contrat entre le Metadata Engine et le futur Record Engine

## Situation actuelle

Le Metadata Engine actuel est un package TypeScript indépendant de NestJS et TypeORM. Ses contrats publics se trouvent notamment dans `packages/metadata-engine/src/domain/metadata.types.ts`, `src/application/metadata.repository.ts` et `src/application/metadata-engine.ts`. L’adaptateur PostgreSQL est dans `packages/database/src/metadata/`. Les entités et migrations de cette persistance représentent les définitions de métadonnées, pas les enregistrements métier.

Les types courants incluent Object, Field et Relation. Les champs déclarent TEXT, NUMBER, BOOLEAN, DATE, DATETIME, UUID, JSON ou ENUM. Une relation contient workspaceId, sourceObjectId, targetObjectId, cardinalité, noms d’endpoints, required, onDelete, universalId, version et timestamps. Les entrées Zod sont strictes et les opérations du repository portent un scope workspace. Le repository offre get/list/create/update/delete pour ces définitions. La persistance utilise des contraintes et des transactions; cela ne crée pas encore de données de records ni de garanties SQL sur leurs valeurs.

Le Metadata Engine n’expose pas à ce stade un snapshot transactionnel versionné de tout le catalogue d’un workspace. Les objets ont des versions et les relations/champs ont leurs versions propres, mais un consommateur ne peut pas inférer une révision cohérente unique couvrant atomiquement objets, champs et relations. Il n’existe pas non plus d’historique immuable des révisions de schéma.

Les tests de `packages/database/src/metadata/postgres-metadata.repository.integration.spec.ts` déclarent déjà des vérifications utiles de persistance, rollback, création concurrente de noms, isolation workspace, UUID connu mais scope incorrect, conflits de versions, persistance des quatre cardinalités déclarées, relations récursives, verrouillage stable et suppression. Ces scénarios testent la persistance des définitions de métadonnées. Ils ne vérifient pas encore les futures contraintes des enregistrements métier. Le fichier exige `METADATA_TEST_DATABASE_URL`, appelle `assertSafeMetadataTestDatabaseUrl` avant connexion et est ignoré lorsque la variable n’est pas fournie. Ce rapport n’a pas exécuté ces tests.

## Frontière recommandée

Le Record Engine dépend d’un contrat de lecture de métadonnées abstrait, jamais de TypeORM ou du repository PostgreSQL. Ce port appartient au boundary d’application et peut d’abord être implémenté par un adaptateur qui appelle le Metadata Engine.

```text
API / worker → Record use cases → MetadataCatalogPort
                           └──→ RecordRepository / TransactionPort
                                     ↓
                              adaptateur PostgreSQL
```

### Contrat de snapshot futur

Un futur `MetadataCatalogPort` devrait fournir, à partir d’un contexte workspace de confiance :

- une `RecordSchemaSnapshot` immuable, cohérente pour l’objet et tous les champs/relations impliqués;
- un identifiant de révision workspace monotone, distinct de la version d’un objet;
- les définitions et identifiants stables, types, contraintes, valeurs par défaut, relations et règles de suppression;
- les propriétés système et champs calculés, avec une distinction explicite entre valeurs inscriptibles et serveur seulement;
- un résultat typé objet absent/inaccessible, sans chargement silencieusement partiel;
- des notifications ou une stratégie d’invalidation après publication d’une révision.

Le Record Engine compile ce snapshot en forme de validation et de requête cacheable sous la clé workspace + révision. Une mutation doit associer son écriture à la révision qu’elle a validée. Si la révision devient incompatible avant commit, elle échoue avec une erreur de schéma obsolète ou recommence sur un snapshot frais. Un cache ne peut jamais devenir la source d’autorité pour le scope ou les permissions.

## Responsabilités séparées

| Contrat | Metadata Engine | Record Engine | Adaptateur de persistance |
|---|---|---|---|
| Définir objets/champs/relations | Autorité | Consomme une lecture cohérente | Stocke définitions seulement |
| Valider une valeur de record | Déclare règles statiques | Valide patch et valeurs runtime | Garantit types, nullabilité, unique/FK réellement matérialisés |
| Identifier un objet et champs | IDs et noms stables | Résout les opérations | Associe IDs de métadonnées aux tables/colonnes générées |
| Autorisation | Ne prouve pas l’identité du client | Applique politique sur contexte acteur/workspace | Reçoit seulement le scope résolu et traduit en SQL sécurisé |
| Relations de records | Définit relation/endpoints | Valide opérations connect/disconnect et cardinalité | FK, index, contraintes et tables de jonction |
| Évolution du schéma | Publie une nouvelle définition | Détecte incompatibilité runtime et planifie compatibilité | DDL, backfill, index, validation et rollback |

## Compatibilité avec les contrats existants

`MetadataScope` expose workspaceId et le repository limite les opérations par ce scope. Le futur Record use case doit recevoir le même identifiant depuis le contexte authentifié, jamais l’accepter comme autorisation parce qu’il apparaît dans un corps de requête. Les méthodes actuelles `getObject`, `listFields` et `listRelations` sont utiles pour un prototype, mais des lectures séparées risquent de combiner des versions différentes. Avant d’autoriser les records, ajouter conceptuellement un accès snapshot cohérent ou une vérification de révision qui se répète jusqu’à obtenir une lecture stable.

Les types de métadonnées actuels ne couvrent pas tous les types spécialisés de Twenty. Solvia doit étendre son contrat uniquement avec des types nécessaires au domaine universel, définis précisément et mappés par le stockage. Un type JSON ne doit pas devenir le contournement implicite d’un schéma dynamique non validé.

Les contraintes `required`, `unique`, min/max et valeurs par défaut présentes dans les définitions ne sont garanties sur aucun record tant que les use cases et le stockage ne les appliquent pas. Le futur adaptateur doit indiquer quelles contraintes sont SQL, applicatives ou les deux. Une vérification applicative seule ne protège pas les insertions concurrentes contre une collision d’unicité.

## Dépendances Nx et frontières

- Le domaine/application Record Engine importe les contrats de métadonnées publics et les ports du Record Engine, sans import de `packages/database`, TypeORM, Nest, REST ou GraphQL.
- `packages/database` fournit des adaptateurs qui implémentent ports de records, transactions, outbox et snapshots de schéma physiques.
- `apps/solvia-api` assemble les providers et adapte REST/GraphQL vers les mêmes use cases.
- `apps/solvia-worker` traite l’outbox, les backfills, les validations différées et les tâches de maintenance.
- Les dépendances doivent être orientées vers l’abstraction et les règles Nx doivent interdire les imports de l’adaptateur par le domaine.

## Contrats encore à définir avant le Record Engine

1. Révision globale du catalogue et mode de publication atomique.
2. Signification exacte des contraintes déclaratives et leur état d’application physique.
3. Relation entre `required` de relation, minimum de références et nullable de FK, séparés pour chaque endpoint.
4. Sémantique delete/restore/destroy et règles par relation.
5. Comportement lors d’une modification incompatible de type, contrainte ou cardinalité.
6. Politique d’autorisation record/champ et format de l’acteur auditable.

