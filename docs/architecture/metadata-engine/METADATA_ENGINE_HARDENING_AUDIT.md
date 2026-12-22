# Audit de durcissement du Metadata Engine

Date : 19 décembre 2026

## Conclusion

Le Metadata Engine est une base cohérente pour cataloguer des définitions de métadonnées. Le domaine ne dépend pas de NestJS, TypeORM, REST, GraphQL ou Redis. PostgreSQL protège les scopes et les références structurelles par des clés étrangères composites. Les écritures d’enfants sérialisent les accès par objet parent et les mutations vérifient la version attendue sous verrou.

L’audit a néanmoins reproduit deux défauts de concurrence et un risque dans le harnais PostgreSQL, puis des défauts de validation et de capacité. Les corrections et tests associés sont consignés ci-dessous. Aucun défaut P0 n’a été confirmé. Les limites de cardinalité des relations, l’absence d’historique de versions et l’absence d’authentification restent des limites explicites ; le moteur ne doit pas encore être utilisé comme contrat complet d’un futur Record Engine ni exposé publiquement sans un principal authentifié.

## Périmètre examiné

- `packages/metadata-engine/src/domain` : types, schémas Zod et erreurs.
- `packages/metadata-engine/src/application` : règles du moteur et port `MetadataRepository`.
- `packages/database/src/metadata` : entités, repository PostgreSQL, tests d’intégration et benchmark.
- `packages/database/src/migrations` : DDL, contraintes, index et stratégie de rollback.
- `packages/rest/src/metadata` et `apps/solvia-api/src` : scope, routes et erreurs HTTP.
- Documentation existante du domaine, de la persistance, de la sécurité, du cycle de vie et des décisions.

Le checkout Twenty est resté en lecture seule. L’audit n’a pas repris ses systèmes CRM, son cache ou son moteur de migration par workspace.

## Défauts confirmés et corrections

| Priorité | Défaut reproduit | Risque | Correction et régression |
| --- | --- | --- | --- |
| P2 | `updateField` et `updateRelation` ne comparaient pas toujours `expectedVersion` au snapshot relu avant validation et pouvaient transmettre au port une fusion calculée depuis une révision périmée. | Le contrat applicatif dépendait entièrement du repository. Le repository PostgreSQL vérifiait déjà la version sous verrou, donc aucun write perdu SQL n’a été reproduit ; un autre adaptateur incomplet aurait pu accepter cette commande périmée. | Comparaison de `expectedVersion` sur la lecture applicative, vérification répétée sous verrou et application du patch explicite seulement. Tests unitaires de contrat et tests PostgreSQL de mises à jour concurrentes. |
| P1 | Le harnais d’intégration acceptait une base dont le nom contenait simplement `test`; une option `?host=` dans une URL PostgreSQL peut remplacer l’hôte apparent `localhost`. | Les migrations et écritures de test pouvaient atteindre une base distante ou non dédiée. | URL limitée au protocole PostgreSQL, à une adresse loopback et au nom exact `solvia_metadata_test` ou `solvia_metadata_benchmark_test`; paramètres de routage `host`, `hostaddr`, `service` et `servicefile` refusés. Nettoyage des fixtures seulement après initialisation et scope connu. Tests unitaires du garde-fou. |
| P2 | `Date.parse` acceptait une date calendrier impossible comme `2026-02-31`. | Valeur par défaut invalide transmise au futur moteur de données. | Vérification du jour calendrier, de l’heure et des minutes/secondes avant parse. Test unitaire avec date impossible. |
| P2 | Un identifiant universel de système valide pouvait dépasser les 200 caractères autorisés après ajout du suffixe généré d’un champ. | Échec SQL tardif lors d’une création atomique d’objet système. | Validation des identifiants générés avant l’appel au repository. Test unitaire sans écriture. |
| P2 | Les valeurs JSON, options ENUM, chaînes brutes et collections d’enfants n’avaient pas toutes de limites applicatives explicites. | Allocation excessive, payloads trop grands et lectures de catalogue non bornées. | JSON borné à 16 KiB, profondeur 20 et 10 000 nœuds ; ENUM borné à 100 valeurs de 255 caractères ; label brut à 1 000 caractères, description brute à 10 000 puis normalisée à 2 000 ; 100 champs et 100 relations incidentes par objet. Les limites d’enfants sont contrôlées sous verrou parent. Tests unitaires et PostgreSQL. |
| P2 | Le DDL créait un index non unique identique à l’index unique `(workspace_id, object_id, name)` des champs. | Espace d’index et travail d’écriture supplémentaires sans nouvel invariant. | Migration additive `RemoveRedundantMetadataFieldIndex` ; après suppression, `EXPLAIN` choisit l’index unique équivalent pour la lecture des champs. Test d’intégration vérifiant les deux noms d’index. Les index séparés source/cible des relations sont conservés : les plans montrent qu’ils servent le `BitmapOr` des requêtes par extrémité. |
| P2 | Le chemin de développement pouvait s’appuyer sur une adresse client influencée par la configuration proxy d’Express. | Un proxy local mal configuré pouvait faire passer une requête distante pour locale. | Le garde vérifie l’adresse socket directe et refuse `Forwarded`, `X-Forwarded-For` et `X-Real-IP`. Test HTTP avec en-tête transféré falsifié. |

Le premier passage de régression a bien échoué sur cinq reproductions : date impossible, JSON profondément imbriqué, identifiant système trop long, version périmée de champ et version périmée de relation. Ces cas ont ensuite été corrigés et passent dans la suite actuelle.

## Points correctement protégés

- Unicité des noms d’objet, des noms de champ dans leur objet, des deux noms relationnels et des identifiants universels non nuls par workspace.
- FK composites sur `(workspace_id, id)` pour les parents et cibles ; les références croisées entre workspaces sont rejetées par PostgreSQL même avec une insertion SQL directe.
- Verrouillage des parents pour créer, modifier ou supprimer un champ. Les relations verrouillent les objets source et cible dans l’ordre lexical de leurs UUID.
- Contrôle de version optimiste sous verrou pour objets, champs et relations ; les versions des objets sont aussi incrémentées lorsqu’un enfant change.
- La suppression d’un objet cascade vers ses champs, mais une relation sortante ou entrante interdit la suppression. Le comportement `onDelete` de relation ne pilote pas la suppression de métadonnées.
- Les requêtes de détail et de page chargent les enfants par lots ; la page d’objets est bornée à 100.
- La garde HTTP refuse les requêtes sans principal en production. L’UUID du chemin n’est jamais interprété comme une preuve d’identité.

## Limites et risques restant ouverts

- `cardinality` enregistre l’une des quatre valeurs, mais aucun stockage d’enregistrements ne l’applique. La direction précise des cardinalités et le côté couvert par `required` ne sont pas encore définis contractuellement. Ne pas consommer ces attributs dans un Record Engine avant une décision dédiée.
- `required`, `unique`, les défauts et contraintes des champs sont des déclarations de schéma, pas des contraintes sur des données qui n’existent pas encore. Changer `dataType` est actuellement impossible via le contrat de mise à jour. Lorsque les Records existeront, toute évolution de type, de valeur requise, d’unicité ou de défaut devra valider/migrer les données dans une opération contrôlée.
- `version` est le compteur de révision courant utilisé pour la concurrence. Il n’existe ni snapshot, ni historique de changements, ni publication, ni rollback logique.
- Seul `workspaceId` est modélisé. Aucun lien Organization/Tenant/Platform n’est présent. Une hiérarchie future doit être introduite avec un modèle d’identité explicite et une migration de scope, pas par convention dans les UUID.
- Les validations de grammaire des noms et du JSON détaillé s’exécutent dans le domaine ; PostgreSQL ne réplique pas toutes les règles Zod. Les écritures directes SQL ne sont pas un chemin d’application pris en charge.
- Le repository impose des limites par objet sous verrou ; un accès SQL privilégié peut les contourner. Ne pas accorder de droits d’écriture directs aux consommateurs de métadonnées.
- Aucun provider d’authentification ni moteur de permissions n’est inclus. Avant exposition, l’hôte doit authentifier le principal et appliquer ses autorisations. Ne pas faire fonctionner le mode `development` derrière un proxy public.
- La migration initiale `down()` refuse de supprimer les définitions. C’est une protection contre la perte de données, mais le rollback exige une migration revue et une sauvegarde.

## Évaluation

Le niveau atteint est celui d’un catalogue de définitions versionné et workspace-scoped avec intégrité structurelle raisonnable. Il est prêt à accueillir d’autres composants comme consommateur de métadonnées, à condition de passer par ses contrats et de traiter les contraintes comme déclaratives. Il n’est pas prêt à piloter des écritures de Records, des permissions, une hiérarchie Organization/Tenant ou une API publique sans travaux complémentaires.

## Améliorations P3 reportées

- Historique immuable, snapshots, publication et restauration des définitions.
- Règles exécutables de cardinalité et de participation des deux extrémités, à décider avec le Record Engine.
- Hiérarchie Organization/Tenant/Platform et politiques d’autorisation.
- Cache distribué, outbox, événements et invalidation inter-processus ; les mesures actuelles ne justifient pas de cache.
