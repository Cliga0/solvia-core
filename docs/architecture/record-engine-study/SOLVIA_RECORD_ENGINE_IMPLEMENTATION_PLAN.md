# Plan progressif d’implémentation du Record Engine

Ce plan est une proposition; aucun composant ci-dessous n’a été développé dans cette mission. L’ordre garde le socle transactionnel et tenant-safe avant les fonctionnalités de requête avancées.

## Étape 0 — Contrats et préparation des métadonnées

**Objectif :** rendre le snapshot consommable et publier une révision cohérente de schéma.

**Composants :** `MetadataCatalogPort`, `RecordSchemaSnapshot`, révision workspace, format de champs inscriptibles, règles relationnelles compilables, codes d’erreur de compatibilité et état de migration.

**Tests indispensables :** lecture cohérente pendant édition concurrente; snapshot ne mélange pas les versions; cache invalide à publication; workspace absent/refusé; mapping de chaque type déclaré.

**Acceptation :** un use case peut obtenir en une lecture une définition cohérente objet/champs/relations et vérifier sa révision au commit.

**Risque :** révision additionnelle et publication atomique nécessitent un changement futur Metadata Engine, hors de cette mission.

## Étape 1 — Fondations et opérations de base

**Objectif :** persister un record d’objet, isoler le workspace, valider et gérer la concurrence.

**Composants :** package `@solvia/record-engine`, contextes acteur/workspace de confiance, RecordRepository et TransactionPort, table typée pilote, create/get/update/delete logique, champs système, validation et expectedVersion.

**Tests indispensables :** tests unitaires domaine et use cases sans PostgreSQL; intégration PostgreSQL dédiée sur CRUD; traversée inter-workspace; propriétés inconnues; null/absent/défaut; conflit expectedVersion; annulation complète de transaction.

**Acceptation :** un tenant ne lit ni ne modifie les rows d’un autre; les contraintes primitives sont SQL; mises à jour concurrentes n’écrasent pas silencieusement.

**Risque :** définition table dynamique et rollback DDL doivent être maîtrisés avant d’activer des objets personnalisés.

## Étape 2 — Persistance des relations simples

**Objectif :** supporter M:1 / 1:M et les cardinalités formelles décidées dans le contrat de relations.

**Composants :** opération connect/disconnect, validate target/workspace/object, FK composite, onDelete restrict/set-null/cascade bornée, unique FK pour 1:1 si retenue, pair d’endpoints cohérente.

**Tests indispensables :** cible absente, mauvais objet, mauvais workspace, deux écritures concurrentes de relation unique, race suppression/connect, delete restrict/cascade/set null, références cycliques permises.

**Acceptation :** relation invalide refusée côté domaine et base; les opérations de modification de relation atomiques sont idempotentes ou retournent conflit précis.

**Risque :** changements de cardinalité après données nécessitent détection des doublons et migration.

## Étape 3 — Lecture de collection et query AST

**Objectif :** liste filtrable, triée, projetée et paginée avec coût borné.

**Composants :** Filter AST typé, opérateurs permis par type, QueryPlanner, projection, cursor keyset stable, tri par ID de départage, page size maximale, filtres relationnels.

**Tests indispensables :** pagination stable avec valeurs identiques/nulles; filtres composés; paramètres SQL; injection via noms/valeurs; index consultés par EXPLAIN sur jeux représentatifs; limites de complexité; absence de N+1 non borné.

**Acceptation :** aucune requête brute fournie par client; coût et nombre d’enregistrements retournés sont bornés; pagination ne perd/duplique pas d’élément pendant scan stable.

**Risque :** joins to-many, comptage exact et tris sur JSON peuvent être très coûteux; commencer par un sous-ensemble documenté.

## Étape 4 — Audit et événements fiables

**Objectif :** rendre les effets secondaires et la traçabilité cohérents avec l’écriture.

**Composants :** audit log immuable minimal, table outbox, clé d’idempotence, worker dispatcher, retries, DLQ/état d’échec, retention configurable.

**Tests indispensables :** record et événement commit ensemble; rollback n’émet rien; crash simulé après commit avant dispatch; retries dupliqués sans effet métier répété; ordre par record ou version si requis.

**Acceptation :** événement durable récupérable par worker, idempotent; log d’audit distinct d’un événement d’intégration.

**Risque :** croissance de l’outbox et données personnelles; définir purge et droits d’accès.

## Étape 5 — Évolution des schémas et grands volumes

**Objectif :** évolution contrôlée de champs/relations avec données déjà présentes.

**Composants :** plan de migration, compatibility check, expand/backfill/validate/contract, jobs reprenables, lock timeout, progression métrique, publication de nouvelle révision.

**Tests indispensables :** ajout de champ requis sur rows existantes, type incompatible, changement enum, création d’index concurrente si supportée, reprise après arrêt, rollback avant publication, compatibilité anciennes instances pendant déploiement.

**Acceptation :** chaque migration fournit préconditions, effets sur données, progression, résultat de validation et procédure de reprise; aucun champ requis ne devient actif sans valeur garantie pour les rows présentes.

**Risque :** certains changements ne peuvent pas être sans blocage et doivent être explicitement refusés ou programmés en maintenance.

## Étape 6 — Associations enrichies, polymorphisme et hiérarchies

**Objectif :** élargir aux cas métiers avancés après mesure et contrat relationnel ferme.

**Composants :** objets associatifs, références d’union typées si besoin, requêtes de hiérarchie, profondeur/cycle policy, temporalité si cas concret.

**Tests indispensables :** intégrité de l’union de cibles, filtres/permissions sur plusieurs types, cycles hiérarchiques, parcours borné, forte cardinalité N:N et mises à jour concurrentes.

**Acceptation :** chaque capacité possède une sémantique SQL/application claire et une stratégie de requête/maintenance mesurée.

**Risque :** polymorphisme générique affaiblit les FK et hiérarchies récursives peuvent coûter cher; ne pas livrer par défaut.

## Scénarios d’architecture à valider

| # | Scénario et comportement attendu | Composants responsables |
|---|---|---|
| 1 | Créer l’objet Client, puis créer plusieurs milliers de clients réels. L’objet obtient une table interne stable; les insertions valident valeurs, version et workspace; liste en curseur. | Snapshot, validator, repository PostgreSQL, index et pagination. |
| 2 | Rendre un champ requis ou changer son type après des milliers de rows. Planifier une migration, analyser les valeurs, backfill et valider avant publication; refuser le changement si conversion non sûre. | Metadata revision, migration planner, worker/backfill et validator. |
| 3 | Créer relation Client–Commande. L’objet cible est résolu dans le même workspace; création de FK composite et indices sans prendre l’ID client comme preuve. | Relation use case, snapshot, schema migrator, FK SQL. |
| 4 | Refuser une relation incompatible avec cardinalité unique. Une contrainte unique SQL ferme la race entre deux requêtes; l’erreur indique conflit de cardinalité. | Validator, contrainte unique, transaction et mappage d’erreur. |
| 5 | Lire un record avec ses relations. Projection et permissions s’appliquent à chaque cible; to-one est chargée efficacement et to-many a sa pagination/limite. | QueryPlanner, authorization et repository. |
| 6 | Deux requêtes modifient le même record. Une version réussit; l’autre compare expectedVersion et obtient conflict, sans perdre la première modification. | Update use case et UPDATE atomique versionné. |
| 7 | Isoler deux workspaces. Les IDs connus d’un autre espace échouent; filtres SQL, FK composite et politiques de sécurité couvrent toutes les opérations. | TrustedWorkspaceContext, repository, PostgreSQL contraintes et tests de pénétration. |
| 8 | Supprimer une cible référencée. RESTRICT échoue par défaut; SET_NULL ou CASCADE seulement si déclarés et compatibles, dans transaction ou job explicite. | Delete planner, relation policy, SQL FK, audit/outbox. |
| 9 | Gérer plusieurs millions de records. Curseur keyset, index ciblés, projection, pas de count exact par défaut; mesure EXPLAIN et maintenance/partition selon charge. | QueryPlanner, indexes, instrumentation et choix storage. |
| 10 | Faire évoluer le moteur sans casser données. Compatibilité de snapshot, expansion avant contract, migrations versionnées et événement/schema history; tests sur ancienne et nouvelle version. | Metadata revision, migration runner, record adapter et stratégie de déploiement. |

## Critères de lancement général

Avant production, valider les migrations sur une base PostgreSQL dédiée, tests d’isolation workspace pour toutes les opérations, contrôle de conflits, restauration des backups, métriques/alertes et répétition de migration sur volumes représentatifs. Une base mémoire ne peut pas valider FK, index, locks, transactions ni plans SQL.

