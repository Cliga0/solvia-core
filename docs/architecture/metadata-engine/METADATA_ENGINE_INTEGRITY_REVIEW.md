# Revue d’intégrité du Metadata Engine

Date : 19 décembre 2026

## Invariants persistés

| Invariant | Protection observée |
| --- | --- |
| Un objet est unique par nom dans un workspace | Index unique SQL `(workspace_id, name)` |
| Un champ est unique par nom dans son objet | Index unique SQL `(workspace_id, object_id, name)` |
| Une relation est unique par nom à chaque extrémité | Deux index uniques, source et cible |
| Un identifiant universel non nul est unique dans un workspace | Index unique partiel par workspace |
| Un champ appartient au même workspace que son objet | FK composite `(workspace_id, object_id)` |
| Source et cible d’une relation appartiennent au workspace de la relation | Deux FK composites workspace-scoped |
| Origine, type, cardinalité, suppression et version sont valides à la persistance | `CHECK` SQL ; le couple `required` + `SET_NULL` est aussi interdit |
| Une création d’objet avec champs initiaux est atomique | Transaction PostgreSQL et rollback observé |

Les contraintes SQL couvrent les invariants concurrentiels et les références de scope. Les grammaires complètes des noms, la forme détaillée des contraintes JSONB et les limites de quantité sont validées par l’application ; les opérations SQL directes restent hors contrat.

Une migration additive supprime l’index non unique redondant sur les champs, car l’index unique portant les mêmes colonnes garde l’accès workspace/objet/nom. Les index dédiés source et cible des relations sont conservés : `EXPLAIN (ANALYZE, BUFFERS)` a montré que PostgreSQL les combine avec `BitmapOr` pour la requête des relations incidentes.

## Scopes workspace

Les recherches repository incluent `workspaceId`. Les mises à jour/suppressions verrouillent une ligne cherchée par workspace et ID ; les champs ajoutent `objectId` et les relations ajoutent `sourceObjectId`. Les tests emploient des UUID valides appartenant à un autre workspace pour les lectures, créations, mises à jour et suppressions. L’insertion directe d’un champ ou d’une relation avec un parent d’un autre workspace échoue sur une FK composite `23503`.

Le modèle ne contient actuellement qu’un UUID workspace. Il n’existe pas de contrainte Organization/Tenant/Platform. Le futur choix doit préciser l’identité propriétaire du workspace et la propagation du scope aux nouvelles tables. Aucun identifiant client ne doit devenir une autorisation implicite.

## Relations : capacité et limites réelles

La table `metadata_relation` peut enregistrer `ONE_TO_ONE`, `ONE_TO_MANY`, `MANY_TO_ONE` et `MANY_TO_MANY`, des noms aux deux extrémités, une relation auto-référentielle, ainsi qu’une source et cible dans le même workspace. Les tests PostgreSQL confirment le stockage des quatre valeurs, les relations réciproques et les relations vers soi-même.

Cela ne prouve pas l’application des cardinalités sur des enregistrements : il n’y a aucun Record Engine, aucune clé étrangère générée, aucune table de jonction et aucune vérification de nombre de références. Le schéma n’indique pas encore contractuellement le sens de lecture des quatre étiquettes ni le côté auquel s’applique `required`. Ces règles doivent être fixées avant qu’un moteur de Records ne les interprète. Le modèle actuel suffit pour un catalogue déclaratif ; une migration additive pourra ajouter des bornes/minimums par extrémité si le contrat futur le demande. Pas de changement irréversible avant cette décision.

`onDelete` est une intention pour les futurs enregistrements. La suppression de métadonnées d’objet suit une règle distincte et explicite : toute relation entrante ou sortante bloque l’opération, quel que soit `onDelete`; il faut supprimer la relation d’abord. Un champ ne peut pas être référencé par une relation actuelle, car les relations pointent uniquement vers des objets.

## Transactions, verrouillage et suppression

- Les écritures de champ prennent le verrou de l’objet parent puis celui du champ. Le verrou parent sérialise aussi les créations de champs et permet de respecter la limite de 100.
- Les mutations d’une relation lisent sa cible puis verrouillent les objets source/cible par UUID trié, avant de verrouiller la relation. Les créations réciproques ont été testées simultanément sans deadlock.
- La suppression d’objet verrouille son parent, vérifie qu’aucune relation n’y est attachée et s’appuie aussi sur `ON DELETE RESTRICT`. Une course avec la suppression relationnelle laisse l’objet et la relation dans un état cohérent ; l’objet n’est pas supprimé par une requête périmée.
- La suppression d’objet cascade vers ses champs (`ON DELETE CASCADE`) et cette conséquence est testée. Il n’existe aucun effet de bord silencieux sur les relations.
- Les créations parallèles de noms identiques et les mises à jour avec une même `expectedVersion` sont arbitrées par le verrou, l’index unique ou le compteur sous verrou.

Le repository est le chemin d’écriture pris en charge. Un compte SQL privilégié qui écrit directement peut contourner les limites applicatives de 100 relations/champs et la validation détaillée Zod ; ne pas distribuer ses identifiants aux consommateurs.

## Versions et changements de schéma

`version` est un compteur optimiste de la définition courante. Il augmente lors d’une mutation de l’objet ou d’un de ses enfants ; chaque champ et relation a son propre compteur. `expectedVersion` ne fournit que le rejet d’une écriture concurrente périmée. Les anciennes versions ne sont pas conservées et l’historique, la publication, le diff et le retour arrière ne sont pas implémentés.

`dataType` n’est pas présent dans `UpdateFieldInputSchema`, donc il ne peut pas être changé par l’API actuelle. Les contraintes `required`, `unique`, limites et défauts sont stockées mais ne s’appliquent à aucune donnée Record. Après l’arrivée des Records, leur modification nécessitera validation des valeurs existantes, migration physique et stratégie de rollback/publication.

## Suppressions et migrations

La migration initiale est la source de vérité du DDL et TypeORM `synchronize` est désactivé. `down()` lève volontairement une erreur plutôt que de détruire les définitions. Une migration de suppression devra être nouvelle, revue, sauvegardée et testée. Les tests PostgreSQL s’exécutent sur une base locale temporaire dédiée, séparée de la base du benchmark.
