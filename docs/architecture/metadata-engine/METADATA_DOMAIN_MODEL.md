# Modèle de domaine

## Portée

Chaque définition est rattachée à un `workspaceId` UUID. Le workspace est la frontière d’isolation de stockage. Solvia ne possède pas encore d’entité tenant/organisation ; un futur contexte d’authentification devra résoudre le workspace autorisé. Le même objet ou nom peut exister dans deux workspaces différents.

## Identités et noms

- `id` est un UUID interne stable généré à la création et utilisé par les relations.
- `universalId` est une clé stable optionnelle des définitions système fournies par Solvia. Elle est absente des définitions personnalisées, sauf si une future importation contrôlée en a besoin.
- `name` est le nom technique, en snake_case et unique dans son espace parent.
- `label` est le texte affichable et modifiable sans changer l’identité.
- `origin` vaut `system` ou `custom`. Le client ne peut pas choisir `system` via les routes CRUD.

## Objet

Un objet décrit une structure métier avec `id`, `workspaceId`, `universalId`, `name`, `label`, `description`, `origin`, `version` et horodatages. Une création peut inclure des champs initiaux ; objet et champs sont insérés dans une seule transaction.

## Champ

Un champ appartient à un objet et définit `id`, `objectId`, `workspaceId`, `name`, `label`, `dataType`, `constraints`, `origin`, `version` et horodatages. La première liste de types est `TEXT`, `NUMBER`, `BOOLEAN`, `DATE`, `DATETIME`, `UUID`, `JSON` et `ENUM`. Une relation est un concept distinct, non un type de colonne.

Les contraintes communes incluent `required`, `unique` et `defaultValue`. Le texte accepte `minLength`/`maxLength`, le nombre `minimum`/`maximum`, et `ENUM` une liste `allowedValues` non vide et sans doublon. La validation vérifie la compatibilité du type et des contraintes. Ces contraintes décrivent une intention pour le futur moteur d’enregistrements ; elles ne créent pas de contraintes sur des tables d’enregistrements inexistantes.

## Relation

Une relation est une définition explicite de `sourceObjectId`, `targetObjectId`, `sourceName`, `targetName`, cardinalité et comportement de suppression. Les cardinalités sont `ONE_TO_ONE`, `ONE_TO_MANY`, `MANY_TO_ONE` et `MANY_TO_MANY`. La relation peut pointer vers le même objet. Les deux objets doivent appartenir au même workspace. Une relation `system` ne peut pas être modifiée ou supprimée par les cas d’utilisation destinés aux utilisateurs.

La base interdit les suppressions d’objets qui ont encore des relations. Il faut supprimer explicitement les relations d’abord. Cela évite les suppressions en cascade invisibles et permet au futur moteur Record de choisir comment implémenter une relation.

## Métadonnées système

Les définitions système sont créées par un chemin interne distinct et portent une `universalId` stable. Elles ne sont pas exposées comme paramètre REST. Les cas d’utilisation refusent leurs mises à jour et suppressions dans le canal utilisateur. Les définitions personnalisées peuvent être modifiées et supprimées tant que les références structurelles l’autorisent.

## Évolution

Chaque objet, champ et relation a un `version` entier incrémenté à chaque mutation. Les mises à jour et suppressions exigent la version attendue ; une version périmée devient un conflit explicite. Ce compteur protège les writes concurrents et sert de révision courante. Il n’implique ni historique immuable, ni publication, ni retour arrière.


## Limites confirmées par l’audit

`version` est uniquement la révision courante utilisée pour le contrôle optimiste ; aucun historique n’est conservé. Les contraintes de champ restent déclaratives tant qu’aucun Record Engine n’existe. Les cardinalités sont persistées, mais leur application aux Records, leur orientation et le côté visé par `required` ne sont pas encore contractualisés. Ne pas interpréter ces attributs dans un moteur de données avant une décision dédiée.
