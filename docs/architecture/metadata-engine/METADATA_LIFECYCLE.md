# Cycle de vie des métadonnées

## Écriture

1. L’adaptateur REST valide la route, le contexte workspace et la forme de la commande.
2. Le cas d’utilisation applique les invariants métier : noms techniques, origine system/custom, cohérence des types, contraintes et références.
3. Le port `MetadataRepository` transmet une commande déjà typée à l’adaptateur PostgreSQL.
4. Le repository ouvre une transaction, verrouille l’objet parent quand une mutation de champ ou relation le concerne, vérifie `expectedVersion`, applique la mutation, puis incrémente la révision du parent.
5. Les index uniques et clés étrangères PostgreSQL arbitrent les collisions concurrentes. Les violations connues deviennent des conflits de domaine.
6. Le commit rend la définition visible aux lecteurs. Aucun événement externe n’est émis avant une transaction validée.

## Créations et mises à jour

Une création d’objet avec champs initiaux est atomique. Les champs initiaux sont validés ensemble avant ouverture de la transaction. Une mise à jour d’objet ou d’enfant est un patch partiel ; l’identifiant reste stable, et les changements de nom/label n’affectent pas les références internes. Le type d’un champ ne peut pas être modifié dans la première version : cette modification nécessitera une stratégie de migration quand des données réelles existeront.

Les champs possèdent leur propre version, et les modifications des enfants incrémentent également la version de l’objet parent afin que les lecteurs puissent invalider un agrégat complet.

## Suppressions

- Un objet système ne peut pas être supprimé via le canal utilisateur.
- Un objet lié à une relation entrante ou sortante ne peut pas être supprimé avant la suppression explicite de ces relations.
- La suppression d’un champ système est refusée. Les champs personnalisés n’ont actuellement pas de dépendants Record à vérifier.
- Une relation système est protégée des mises à jour/suppressions utilisateur.
- Les FKs SQL restent le dernier rempart contre une incohérence qui échapperait au contrôle applicatif.

## Publication et synchronisation

La version courante est immédiatement lisible après commit. Il n’y a pas de brouillon séparé ni de statut publié, car aucun Record Engine ne consomme encore des versions compatibles de schéma. Les événements distribués et les abonnements sont reportés. Quand un consommateur durable sera ajouté, écrire l’événement d’outbox dans la même transaction que le changement, puis le distribuer après commit.

## Gestion des erreurs

Les erreurs métier distinguent validation, absence, conflit de nom, conflit de version, métadonnée système protégée et référence active. Une erreur SQL inattendue provoque rollback et remonte comme erreur interne ; elle n’est pas convertie en succès. Les transactions sont limitées à un agrégat workspace et aux écritures qu’il faut rendre atomiques.


## Garanties de concurrence vérifiées

Les mutations de champ et de relation n’appliquent que le patch demandé après verrouillage et contrôle de la version courante. La version relue avant transaction ne suffit pas à valider une écriture : `expectedVersion` est revérifié sur la ligne verrouillée. Les relations verrouillent leurs objets source et cible selon le même ordre d’UUID afin de sérialiser aussi les créations réciproques.
