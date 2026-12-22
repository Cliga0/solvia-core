# Architecture cible du Record Engine Solvia

## Principes

Le Record Engine sera un module métier du monolithe modulaire, pas un service réseau séparé. Il manipule les valeurs et relations des enregistrements à partir d’un snapshot de métadonnées. Son domaine n’importe ni NestJS, REST, GraphQL, TypeORM, Redis, PostgreSQL ni les types HTTP. Un chemin d’exécution commun sert tous les adaptateurs.

La première version doit être transactionnelle, scopée au workspace de confiance et testée contre un vrai PostgreSQL. Elle doit supporter un nombre borné de capacités déclarées plutôt que de traduire un langage arbitraire en SQL.

## Organisation proposée

```text
packages/record-engine/src/
  domain/
    record.ts, record-id.ts, record-version.ts
    record-value.ts, record-schema.ts, record-error.ts
    query/record-filter.ts, query/record-sort.ts
  application/
    use-cases/create-record.ts
    use-cases/get-record.ts
    use-cases/list-records.ts
    use-cases/update-record.ts
    use-cases/delete-record.ts
    services/record-validator.ts
    services/record-query-planner.ts
  ports/
    record-repository.ts
    metadata-catalog.port.ts
    transaction.port.ts
    authorization.port.ts
    event-outbox.port.ts
    clock.port.ts
packages/database/src/records/
  postgres-record-repository.ts
  postgres-transaction-manager.ts
  postgres-schema-migrator.ts
  postgres-outbox-repository.ts
apps/solvia-api/src/record-api/
  REST/GraphQL controllers, DTOs, error mapping
apps/solvia-worker/src/record-jobs/
  outbox delivery, backfill and schema operation handlers
```

N’ajouter pas `domain services`, `unit of work` ou une couche supplémentaire si les règles se maintiennent dans des value objects et use cases lisibles. Les ports listés sont des frontières observables nécessaires à la persistance, autorisation, schéma et transaction; ils ne doivent pas tous devenir des interfaces génériques de framework.

## Modèle d’exécution

### Identité et valeurs

Un record possède un identifiant opaque UUID, un objectMetadataId et un workspaceId qui viennent du contexte et du schéma serveur. Les champs système `id`, `createdAt`, `updatedAt`, `deletedAt` et l’acteur d’écriture sont réservés au serveur. Le payload métier est un dictionnaire de FieldId → valeur typée ou, à la frontière API, nom public résolu par le snapshot.

L’écriture distingue champ absent (ne pas modifier), null explicite, défaut appliqué à la création et valeur serveur seulement. Les propriétés inconnues sont refusées. Les JSON sont bornés en taille/profondeur; les enums et nombres sont validés contre le snapshot. Les règles `required`, unique, min/max doivent être évaluées dans l’application et matérialisées SQL quand elles ont une sémantique d’intégrité concurrente.

Les types doivent conserver leur sémantique métier : les montants et quantités financières utilisent un type décimal de précision déclarée, jamais un flottant binaire générique; les dates distinguent date civile et instant horodaté; les unités physiques et devises ne sont pas des nombres sans contexte. Les types `NUMBER` et JSON actuels ne suffisent pas à garantir seuls ces invariants. Cette évolution est une extension de contrat à concevoir avant le premier usage financier, pas un motif pour introduire une couche de types abstraite sans besoin.

### Use cases et ports

- `CreateRecord`: lit le snapshot, valide le payload, vérifie permission et références, ouvre transaction, insère record/relation, écrit audit/outbox, commit, retourne une projection autorisée.
- `GetRecord`: requête par workspace + objet + id; filtre soft delete et permissions en SQL; charge la projection demandée et relations avec une limite de profondeur/coût.
- `ListRecords`: accepte un AST de filtres/tris typé, projection explicite, page par curseur et ordre stable; toute liste doit être bornée.
- `UpdateRecord`: patch sémantique, expectedVersion/ETag obligatoire, comparaison de version atomique, mutation des relations en transaction, audit/outbox.
- `DeleteRecord`: définit le mode soft/hard et vérifie les références/actions de relation avant de muter. Hard destroy et purge sont des capacités séparées, protégées et auditables.

### Ports essentiels

`MetadataCatalogPort` fournit un snapshot stable. `RecordRepository` reçoit explicitement le workspace, l’objet, les filtres typés et l’identité de record; aucune méthode ne prend un nom de table fourni par l’appelant. `TransactionPort` porte la transaction et l’écriture atomique des événements. `AuthorizationPort` évalue acteur et opération puis retourne des restrictions que l’adaptateur applique; il ne doit pas filtrer seulement le résultat déjà lu. `EventOutboxPort` enregistre l’événement dans la même transaction que la modification.

## Sécurité et isolation

L’API authentifie l’appelant et résout l’espace de travail depuis la session/token et les memberships côté serveur. Les use cases reçoivent un `TrustedWorkspaceContext` et un `ActorContext`. Un workspaceId transmis par le client est ignoré ou vérifié contre ce contexte, jamais cru.

Chaque requête SQL de record filtre workspace_id, object id/table et permissions. Un objet absent d’un workspace doit être indistinguable d’un objet interdit pour les réponses qui risquent d’exposer son existence. Les FK de référence sont composées avec workspace_id. En défense supplémentaire, étudier Row Level Security PostgreSQL avec un rôle runtime différent du propriétaire/migrateur et un contexte transactionnel; le filtre SQL explicite demeure requis. Une variable de session que le même rôle applicatif peut régler arbitrairement n’est pas, seule, une frontière forte contre un attaquant disposant de SQL arbitraire.

Le langage de filtre n’expose jamais SQL brut. Les identifiants de table/colonne proviennent exclusivement du catalogue serveur et sont échappés; les valeurs sont paramétrées. Les budgets limitent pages, profondeur, nombre de relations, nombre de critères, taille JSON, durée et agrégats coûteux.

## Relations, transactions et concurrence

Le moteur consomme le contrat de relation cible dans `METADATA_RELATION_CONTRACT.md`. Au premier jalon, les relations persistées sont des références simples validées dans le même workspace; les deux côtés sémantiques doivent rester synchronisés. Les N:N enrichies sont des objets associatifs ordinaires reliés à leurs deux objets. Les références polymorphes ont besoin d’une union de cibles finie et validée; ne pas ajouter de référence libre objectId/recordId sans garantie.

Toute création/mise à jour du record et de ses liens, les contraintes relationnelles, l’incrément de version et l’outbox forment une transaction. `UPDATE ... WHERE id = ? AND workspace_id = ? AND version = ?` atomique détecte les conflits; si aucune ligne n’est modifiée après autorisation, retourner un conflit ou not-found selon la politique de divulgation. Une écriture de version ne doit pas être suivie d’une écriture événementielle indépendante non durable.

Les suppressions suivent onDelete déclaré et prévalidé: RESTRICT refuse; SET_NULL est permis uniquement si le lien peut devenir facultatif; CASCADE parcourt/valide le graphe et doit être explicitement activé avec limite transactionnelle ou traitement planifié pour gros volumes. Le mode soft-delete doit définir si les références restent valides, deviennent invisibles ou se détachent. L’option par défaut recommandée pour supprimer une cible référencée est RESTRICT.

## Vérification par domaines

- **RH :** `Employee` peut avoir une référence auto-récursive vers `manager`; l’écriture refuse un superviseur hors workspace. Une règle d’acyclicité hiérarchique est distincte de la FK et nécessite une vérification transactionnelle ou un modèle de fermeture si les parcours deviennent fréquents.
- **Projets :** `ProjectMembership` est un objet associatif entre `Employee` et `Project`, avec rôle, période et allocation. Une N:N simple ne peut pas porter ces invariants temporels et attributs du lien.
- **Finance :** `JournalEntry` et `JournalLine` sont des records distincts; montant décimal, devise et règle équilibrage débit/crédit demandent validation applicative transactionnelle. Une entrée comptabilisée doit être immuable ou corrigée par contre-écriture selon le futur module financier.
- **Inventaire :** `StockMovement` référence article, emplacement et source métier; mouvements append-only et concurrence de stock ne se réduisent pas à écraser une quantité JSON. Un solde peut être une projection reconstruisible.
- **Organisation :** une relation parent/enfant prend en charge l’arborescence physique, mais la limite de profondeur et l’interdiction de cycles sont des règles explicites à décider; la FK seule ne détecte pas les cycles.

Ces exemples vérifient que le moteur porte l’identité, les valeurs typées, les références et transactions. Les règles comptables, RH ou de stock restent dans de futurs modules métier, pas dans le noyau universel.

## Lecture et performances

Le filtre est un AST domaine (AND/OR limités, comparateurs compatibles avec le type, relation quantifiée explicite). Le planner valide le coût et compile le SQL via une whitelist. Le tri doit finir par un identifiant unique; la pagination utilise un curseur de clé composite. Un total exact est optionnel car coûteux. Projections évitent le sur-fetching. Les relations to-one peuvent être jointes lorsque le plan est contrôlé; les to-many sont chargées en lot ou demandées par une requête paginée dédiée, sans N+1 non borné.

Les limites, requêtes lentes, profondeur et révisions de schéma sont observables par métriques structurées, avec workspace/objet pseudonymisés si nécessaire. Aucun cache de valeur record n’est requis au départ; le cache de snapshot de schéma est invalidé par révision.

## Erreurs structurées

Le domaine distingue validation, champ inconnu, schéma obsolète, record absent, permission, conflit de version, unicité, référence invalide, cardinalité, relation restreinte, migration en cours et dépassement de budget. Les adaptateurs traduisent ces codes vers REST/GraphQL sans retourner SQL, stack trace ou information d’un autre workspace.

