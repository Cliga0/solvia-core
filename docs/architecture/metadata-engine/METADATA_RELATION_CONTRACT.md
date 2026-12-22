# Contrat relationnel cible de Solvia

**Statut :** proposition de contrat architectural, issue d'une lecture du code actuel et du checkout local de Twenty. Ce document ne décrit pas une capacité déjà implémentée. Il ne modifie ni le Metadata Engine ni le schéma SQL.

## 1. Vision et réponse courte

Solvia doit représenter une relation comme **une définition logique unique entre deux extrémités nommées**. Chaque extrémité désigne un objet et exprime, pour un enregistrement de cet objet, combien d'enregistrements de l'autre extrémité peuvent ou doivent être liés.

La relation logique porte l'identité, le scope et la révision de définition. Ses deux extrémités portent les noms de navigation, les bornes de multiplicité et, lorsque nécessaire, les règles propres à chaque côté. L'orientation de création ou de stockage physique ne définit pas la sémantique de la relation. L'inverse est une projection de la même définition, jamais une seconde définition indépendante.

Le contrat distingue explicitement :

- **la définition** : ce que le modèle autorise ou exige ;
- **la participation** : combien de liens chaque enregistrement doit ou peut avoir ;
- **la représentation physique** : FK, table de liens ou autre adaptation choisie par le Record Engine ;
- **la garantie exécutée** : validation transactionnelle et contraintes de persistance appliquées aux Records.

Une définition de métadonnées ne prouve jamais, à elle seule, que les données existantes respectent la relation.

## 2. Portée

Ce contrat vise les relations binaires entre deux objets de métadonnées, y compris les relations réflexives entre deux enregistrements du même objet. Les liens N:N simples sont pris en charge comme associations sans attributs propres. Dès qu'un lien porte des données, une identité, un cycle de vie ou des règles métier, il est modélisé comme un objet associatif ordinaire relié aux objets participants.

Les relations conditionnelles, temporelles, polymorphes ouvertes, n-aires et inter-workspaces sont des extensions séparées. Elles ne doivent pas être simulées par une paire d'identifiants libres ou par des champs JSON sans garantie de type.

## 3. Terminologie et modèle conceptuel

### 3.1 Relation et extrémités

Une définition de relation possède une extrémité A et une extrémité B. Pour une définition existante, ces identifiants d'extrémité sont stables ; leur nom de navigation peut évoluer selon les règles de migration de schéma.

Pour chaque extrémité :

- `objectId` désigne l'objet dont les enregistrements se trouvent à cette extrémité ;
- `name` est le nom technique de la navigation disponible depuis cet objet vers l'autre extrémité ;
- `min` et `max` fixent le nombre de liens par enregistrement de cet objet ;
- `max = null` signifie sans maximum métier déclaré, et non sans limite opérationnelle ou de ressource.

La multiplicité de A compte les enregistrements B reliés à **un enregistrement A**. Celle de B compte les enregistrements A reliés à **un enregistrement B**.

```mermaid
classDiagram
  class RelationDefinition {
    id: UUID
    workspaceId: UUID
    universalId: string?
    version: integer
    origin: system | custom
  }
  class EndpointA {
    objectId: UUID
    name: string
    min: integer
    max: integer | null
  }
  class EndpointB {
    objectId: UUID
    name: string
    min: integer
    max: integer | null
  }
  RelationDefinition *-- EndpointA
  RelationDefinition *-- EndpointB
```

`EndpointA` et `EndpointB` sont d'abord des valeurs constitutives de la relation, pas des entités autonomes ayant leur propre cycle de vie. La persistance peut garder une ligne relationnelle avec les colonnes des deux extrémités. Une table d'extrémités séparée ne devient justifiée que si Solvia prend en charge des relations à plus de deux extrémités ou si les extrémités acquièrent des cycles de vie indépendants.

### 3.2 Multiplicité, cardinalité et optionalité

Une multiplicité s'écrit `[min, max]` :

| Multiplicité | Sens |
| --- | --- |
| `0..1` | aucun ou un lien ; côté facultatif et au plus un |
| `1..1` | exactement un lien ; côté obligatoire et au plus un |
| `0..*` | zéro à plusieurs liens ; côté facultatif et multiple |
| `1..*` | au moins un lien ; côté obligatoire et multiple |
| `m..n` | au moins `m` et au plus `n` liens, si le profil d'exécution le prend en charge |

`min` est une règle de participation : combien de liens un enregistrement doit avoir au minimum. `max` borne le degré de l'enregistrement. L'optionalité signifie uniquement `min = 0`. Le mot `required` est donc un raccourci incomplet sans extrémité nommée ; il est supprimé du contrat canonique et remplacé par un minimum par extrémité.

Exemples de correspondance avec les quatre valeurs actuellement stockées par Solvia, en prenant A pour l'ancien `source` et B pour l'ancien `target` :

| Ancienne cardinalité | Multiplicité A | Multiplicité B |
| --- | --- | --- |
| `ONE_TO_ONE` | `0..1` | `0..1` |
| `ONE_TO_MANY` | `0..*` | `0..1` |
| `MANY_TO_ONE` | `0..1` | `0..*` |
| `MANY_TO_MANY` | `0..*` | `0..*` |

Dans la compatibilité initiale, `required = true` est interprété comme `min = 1` pour l'extrémité A, correspondant à l'ancien côté source. Cette décision rend l'ancien booléen déterministe ; elle n'affirme pas que le Record Engine actuel l'applique. Les conversions doivent être explicites dans toute migration ou import de définitions.

Le contrat cible autorise des bornes entières non négatives avec `min <= max`, et `max` fini positif ou illimité. Le premier profil exécutable peut supporter seulement `min ∈ {0,1}` et `max ∈ {1, illimité}`. Une définition utilisant d'autres bornes doit être refusée ou déclarée non activable tant que le Record Engine ne sait pas les garantir ; elle ne doit pas être acceptée silencieusement.

### 3.3 Cardinalité, nullabilité, unicité et intégrité

- **Cardinalité** exprime un nombre de liens permis par enregistrement, à une extrémité.
- **Optionalité** exprime `min = 0` à cette extrémité.
- **Nullabilité** est un détail de stockage d'une représentation à référence unique. Elle n'est pas le contrat universel d'une relation : une association N:N n'a pas une FK nullable représentant l'ensemble de ses liens.
- **Unicité** est une conséquence d'une borne maximale `max = 1` quand la représentation le permet. La contrainte doit porter sur les liens réellement écrits, pas seulement sur la définition.
- **Intégrité référentielle** garantit qu'un lien vise un enregistrement existant et autorisé dans le scope attendu.

Une relation peut être valide structurellement tout en ayant des enregistrements incomplets pendant une transaction. Le contrat porte sur l'état validé au commit, sauf si un futur statut de brouillon est explicitement défini.

## 4. Orientation, nommage et inverse

### 4.1 Orientation logique

Une association est logiquement symétrique en ce sens que les deux extrémités appartiennent au même lien. Les rôles nommés peuvent toutefois exprimer des sens métier distincts : `manager`/`reports`, `parent`/`children`, `invoice`/`payments`.

Le Record Engine choisit, selon le type et les performances, où stocker les références. Il ne peut pas faire de `source` un propriétaire sémantique implicite. Si un format d'échange ou un adaptateur a besoin d'un sens déterministe, A/B reste une convention d'identification stable et non une règle d'intégrité.

### 4.2 Définition unidirectionnelle et bidirectionnelle

La définition contient les deux noms d'extrémité afin que l'inverse ne soit jamais créé ou modifié comme une deuxième relation. La navigation à l'exécution peut exposer un ou les deux noms selon l'interface, mais une navigation masquée n'efface ni les liens ni les contraintes de l'autre extrémité.

La première version peut exposer les deux noms par défaut. Ajouter une propriété `navigable` n'est justifié que par un consommateur concret ayant besoin de masquer une projection ; ce drapeau ne change jamais la cardinalité ni l'intégrité.

### 4.3 Noms et collisions

Chaque nom d'extrémité doit être unique dans le namespace de propriétés de l'objet concerné, avec les champs scalaires, les autres extrémités et les propriétés système réservées. Cette règle évite qu'un futur Record API, REST ou schéma généré ne voie deux propriétés portant le même nom.

Pour une relation réflexive, les deux noms sont dans le même namespace d'objet et doivent donc être distincts, par exemple `manager` et `reports`. Renommer un côté ne change pas l'ID de la relation ; les migrations d'API ou alias temporaires sont gérés séparément.

## 5. Relations réflexives et hiérarchies

Une relation peut relier deux enregistrements du même objet. Les deux rôles restent distincts. Par défaut, un enregistrement ne peut pas se relier à lui-même ; une exception doit être déclarée si un domaine concret la justifie.

Les cycles ne sont pas interdits pour toutes les relations réflexives ou tous les graphes : des relations de connaissance ou des graphes de dépendance peuvent avoir des cycles selon leur domaine. Une relation marquée hiérarchique ou acyclique doit en revanche garantir l'absence de cycle dans ses liens validés.

Pour une hiérarchie :

- **arbre à parent unique** : un enregistrement a `0..1` parent et un parent a `0..*` enfants ;
- **DAG multi-parent** : plusieurs parents sont permis, mais les cycles restent interdits ;
- **graphe général** : cycles autorisés si la définition ne déclare pas une contrainte d'acyclicité.

Une FK ou une table d'adjacence suffit pour stocker les arêtes, mais ne suffit pas à interdire un cycle. Le Record Engine doit vérifier l'acyclicité avec un parcours transactionnel (par exemple une CTE récursive), un verrou couvrant le graphe pertinent ou une représentation dérivée justifiée par les mesures. Un verrou par enregistrement isolé ne protège pas toujours contre deux ajouts concurrents qui créent ensemble un cycle.

L'adjacence est le stockage initial recommandé pour sa simplicité. Une table de fermeture ou un chemin matérialisé est une optimisation ultérieure : ils accélèrent certains parcours mais rendent les déplacements de sous-arbres et la concurrence plus complexes. La profondeur d'un parcours doit être bornée par une limite opérationnelle de requête, distincte de la profondeur sémantique autorisée.

## 6. Associations enrichies

### 6.1 Relation N:N simple

Un N:N sans données propres est un ensemble de liens entre deux enregistrements. Le Record Engine peut le stocker dans une table de liens comprenant le workspace, l'ID de relation et les identifiants typés des deux enregistrements. Une unicité sur la paire d'extrémités empêche le même lien d'être inséré plusieurs fois, sauf si le modèle adopte explicitement une sémantique multiensemble.

### 6.2 Objet associatif explicite — choix recommandé pour les attributs

Si le lien porte `role`, dates, pourcentage, quantité, prix, statut, historique ou identité propre, il devient un objet associatif normal, par exemple `ProjectMembership` entre `Employee` et `Project`. Deux relations distinctes relient l'objet associatif à chacun de ses participants ; les attributs sont des champs normaux de l'objet.

Cela rend le lien interrogeable, adressable, auditable et gouvernable par les mêmes mécanismes que les autres Records. Les règles telles que « une seule adhésion active par employé et projet » nécessitent une contrainte composée portant sur les participants et éventuellement la période ; le `unique` actuel d'un champ ne suffit pas à l'exprimer.

### 6.3 Abstraction générique de relation enrichie — rejetée comme modèle de base

Stocker un JSON d'attributs arbitraires sur chaque arête déplace vers le Record Engine la validation des champs, l'indexation, les filtres, les permissions et l'évolution de schéma sans fournir aux liens l'identité d'un objet normal. Ce modèle n'est pas retenu comme contrat de base. Une représentation interne peut être optimisée plus tard, à condition de préserver la sémantique d'un objet associatif visible.

## 7. Polymorphisme et cibles multiples

Une référence polymorphe libre `(objectType, recordId)` n'offre pas de FK SQL simple et permet des références invalides si le type ou l'ID ne correspondent pas. Solvia ne doit pas l'autoriser par défaut.

Un besoin comme `Activity` reliée à `Customer`, `Order` ou `Project` est d'abord modélisé par des relations explicites distinctes et facultatives, avec une règle applicative indiquant le nombre de cibles autorisé. Si le polymorphisme devient un besoin transversal, le contrat est une **union fermée de types cibles** : l'ensemble cible est défini et validé par métadonnées, la référence stockée conserve son type, son workspace et son ID, et la persistance garantit que l'enregistrement existe et appartient à l'un des types autorisés.

Pour garantir les références de l'union, le Record Engine devra choisir une clé d'identité globale typée et référentiellement vérifiable ou un autre stockage par branche qui conserve de vraies contraintes FK. La validation applicative seule ne suffit pas en cas de concurrence. L'union doit être mise à jour explicitement lorsqu'un type est ajouté ou retiré. Les unions ouvertes et les références vers n'importe quel objet ne sont pas retenues.

Les relations vers plusieurs cibles indépendantes peuvent être modélisées comme plusieurs relations binaires. Une relation n-aire (par exemple un tarif applicable à un produit, une région et une période) devient un objet associatif avec une relation vers chacun de ses participants, et non une nouvelle primitive de relation n-aire.

## 8. Intégrité, suppressions et modifications

### 8.1 Répartition des garanties

| Invariant | Metadata Engine | Record Engine | PostgreSQL / persistance |
| --- | --- | --- | --- |
| Deux extrémités, noms valides, min/max cohérents | Valide et versionne la définition | Consomme la définition active | Contraintes de colonnes et d'unicité des définitions |
| Objets existants et même workspace | Valide le scope lors de l'écriture | Utilise le scope de confiance | FK composites `(workspaceId, objectId)` |
| Enregistrement cible existant | Ne peut pas le garantir aujourd'hui | Vérifie toute écriture de lien | FK vers une identité Record typée ou table de liens FK |
| Maximum `1` | Déclare la borne | Applique et revalide sous concurrence | FK unique / index unique si la représentation le permet |
| Minimum `1` ou `m` | Déclare la borne | Garantit l'état complet au commit | Contrainte différée, trigger ou validation transactionnelle si nécessaire |
| Maximum/minimum au-delà du profil actif | Refuse une définition non supportée à l'activation | Doit implémenter une validation cohérente | Verrouillage/contraintes adaptées aux agrégats |
| Acyclicité | Déclare la règle si activée | Vérifie les changements de graphe | Une FK seule ne garantit pas l'absence de cycle |
| Unicité d'un couple d'associés | Peut porter la règle de schéma | Détecte et transforme les mutations | Contrainte unique composée |
| Suppression d'un objet de métadonnées | Bloque ou exige une migration explicite | Vérifie les données impactées | FK internes RESTRICT/CASCADE selon la relation de métadonnées |

Le Metadata Engine valide la forme et la cohérence des bornes, l'existence des objets cibles dans le même workspace, l'unicité des noms d'extrémité, les règles système et les capacités effectivement supportées. Il ne prétend pas vérifier des liens de Records absents.

Le Record Engine garantit que chaque mutation aboutit à un état cohérent au commit. PostgreSQL protège les invariants structurels qui peuvent être exprimés par des clés étrangères, contraintes uniques, vérifications ou contraintes différées. Une requête concurrente ne doit pas pouvoir dépasser un maximum en se fondant sur un simple `COUNT` non verrouillé.

### 8.2 Scope et objets système

La première version garantit que les deux extrémités d'une définition appartiennent au même workspace. Les clés de lien Record portent le workspace et l'identité de l'objet afin qu'une FK composite puisse empêcher les références inter-workspaces. Un workspace fourni par un client n'est pas une preuve d'autorisation : le contexte de confiance est résolu en amont.

Aucune hiérarchie `Platform / Organization / Tenant / Workspace` n'est ajoutée par ce contrat. Un besoin futur de partage inter-workspaces doit spécifier l'autorisation, la révocation, la suppression, la confidentialité et les transactions transfrontalières ; il ne doit pas supprimer le contrôle du scope.

Les relations système sont créées par le chemin interne du Metadata Engine et leurs objets système sont protégés contre les mutations utilisateur. La politique de référence vers un objet système doit rester explicite ; une définition personnalisée peut référencer un objet système du même workspace si les règles de plateforme l'autorisent.

### 8.3 Suppression de Records

Les politiques s'expriment du point de vue d'une extrémité : « si un Record de l'autre extrémité est supprimé, que faire des Records qui le référencent par cette extrémité ? » Les noms cibles proposés sont :

- `RESTRICT` : refuser la suppression tant que des liens concernés existent ; valeur par défaut ;
- `DETACH` : retirer les liens concernés, puis refuser la transaction si cette opération laisse un Record survivant sous son minimum obligatoire ;
- `DELETE_REFERENCING_RECORD` : supprimer les Records qui portent ces liens ; option destructive à différer jusqu'à l'existence d'un protocole de cascade transactionnel auditable.

`SET_NULL` est un effet physique, pas une politique universelle. Il correspond à `DETACH` uniquement si l'extrémité peut être facultative et si sa représentation est une référence simple. `CASCADE` doit être évité comme nom seul, car il ne dit pas si l'on supprime l'arête, le Record référent ou les deux extrémités.

La suppression d'un Record A supprime naturellement ses liens sortants ; elle ne supprime pas les Records B reliés, sauf règle explicite. Toutes les suppressions multi-liens sont atomiques et revalident les minima des Records survivants.

### 8.4 Suppression ou changement d'une définition

La politique `onDelete` des futurs Records ne contrôle pas la suppression de la définition de relation. En l'absence de Records, le Metadata Engine peut supprimer une définition personnalisée après vérification de ses dépendances structurelles. Une fois des liens persistés, supprimer une définition, une extrémité ou un champ associé exige une migration de données validée ; le comportement par défaut est de bloquer la modification si elle détruit ou rend ininterprétables des liens.

Rendre une multiplicité plus restrictive, changer le type de cible, activer une obligation ou modifier une politique de suppression demande une vérification des Records et un plan de correction. Les renommages conservent l'ID relationnel et peuvent exiger une compatibilité temporaire pour les consommateurs d'API. L'ID du Record est immuable, donc `onUpdate` n'est pas un concept métier nécessaire ; un renommage de métadonnée ne cascade pas dans les liens.

## 9. Contrat d'exécution du futur Record Engine

### 9.1 Stockage

- Une référence dont le maximum côté référent vaut `1` peut être représentée par une FK nullable ou non selon son minimum, avec le workspace et l'identité du type inclus dans l'intégrité.
- Une relation 1:1 exige une unicité sur la référence propriétaire ; le choix de l'extrémité de stockage ne change pas le contrat de lecture inverse.
- Un 1:N utilise une FK du côté qui peut avoir au plus un lien ; les filtres inverses utilisent un index par workspace et FK.
- Un N:N sans attributs utilise une table de liens avec FK de chaque côté, clé composée ou autre ID technique plus unicité de la paire, et index dans les deux directions.
- Un objet associatif est stocké comme tout objet, avec deux relations vers les objets participants et ses propres champs.
- Les relations réflexives utilisent les mêmes règles, avec deux rôles distincts et une vérification de cycle si demandée.

Le choix entre tables par objet et registre d'identité partagé reste une décision du Record Engine. Dans les deux cas, un identifiant de record non qualifié par son type et son workspace ne constitue pas une référence suffisante. Les migrations doivent produire une vraie garantie référentielle, pas seulement une validation du JSON d'entrée.

### 9.2 Lectures, parcours, filtres et agrégations

Le Record Engine résout un nom de navigation vers une définition relationnelle et un endpoint typé, puis charge les Records avec des lectures en lot. Il fournit des filtres et agrégations dans les deux sens sans exposer les tables physiques comme contrat public. Les parcours multi-niveaux ont une profondeur et un budget de requête bornés. Les relations N:N et hiérarchiques ont des index adaptés à chaque sens de traversée.

Les agrégations ne contournent ni le scope du workspace ni les permissions à venir. Le moteur de requête doit appliquer l'autorisation sur chaque ensemble de Records traversé, pas seulement sur l'objet racine.

### 9.3 Transactions et concurrence

Toute mutation relationnelle valide au commit l'état complet des extrémités touchées. Pour une borne maximale supérieure à un, l'ajout de lien doit sérialiser les écritures concurrentes du même Record ou utiliser une contrainte SQL équivalente ; lire le nombre de liens puis insérer sans verrou n'est pas suffisant. Les verrous sont acquis dans un ordre stable (workspace, objet, ID record, puis relation) pour limiter les deadlocks.

Un transfert de relation (retirer un lien A-B et ajouter A-C) se fait dans une transaction unique et peut donc satisfaire un maximum ou minimum que des mutations séparées violeraient temporairement. Les imports et opérations en lot appliquent les mêmes garanties à l'ensemble validé.

### 9.4 Évolution et révisions

Le `version` actuel protège les mutations concurrentes d'une définition ; il n'est pas un historique. Avant que les Records ne consomment les définitions, le Metadata Engine peut conserver une seule version courante. Quand le Record Engine est introduit, tout changement incompatible doit passer par une migration explicite et une version de schéma lisible par les Records. Les snapshots, publication et historique immuable ne sont nécessaires que lorsque plusieurs états de schéma doivent coexister ou être restaurés.

Les changements de relation suivent les mêmes étapes : analyser les Records concernés, calculer les pertes ou corrections, exécuter la migration sous verrouillage adéquat, puis activer la nouvelle définition. Un échec conserve l'ancien état et l'ancien contrat actif.

## 10. Capacités avancées et ordre de priorité

| Capacité | Décision | Priorité | Motif / condition d'ouverture |
| --- | --- | --- | --- |
| 1:1, 1:N, N:1, N:N | Contrat de base | P0 pour Record Engine | Combinaisons de multiplicité les plus courantes ; le stockage reste un détail |
| `min/max` par extrémité | Contrat cible ; profil d'exécution progressif | P1 | Supprime l'ambiguïté de `required` ; les minima exigent une validation au commit |
| Auto-référence | Contrat de base | P1 | RH, catégories, organisations, dépendances ; nécessite des rôles distincts |
| Liens avec attributs | Objet associatif explicite | P1 | Champs, identité, cycle de vie et index normaux ; évite un JSON générique sur les arêtes |
| Hiérarchie acyclique | Extension typée d'une relation réflexive | P1 | Sert arbres/DAG ; demande un contrôle de cycle concurrentiel |
| Suppression `RESTRICT` / `DETACH` | Contrat de base | P1 | Effets prévisibles et atomiques ; `RESTRICT` est le défaut |
| Suppression de Records référents | Reportée | P2 | Cascade transitive peut effacer un graphe important ; nécessite journal et plan d'impact |
| Polymorphisme à union fermée | Reporté jusqu'au besoin transversal | P2 | Exige identité typée et FK vérifiable pour chaque branche |
| Maximum fini supérieur à 1 | Contrat cible, profil activé sur capacité | P2 | Vérification de compte concurrente plus coûteuse qu'une FK unique |
| Relations temporelles | Champs d'objet associatif d'abord | P2 | Valid time, chevauchement et historique ont des règles spécifiques |
| Relations conditionnelles | Règles de validation séparées, pas intégrées à la relation v1 | P2 | La condition peut dépendre de champs et nécessite un moteur de règles |
| Relations n-aires | Objet associatif | P2 | Réutilise objets, champs et relations binaires |
| Relations inter-workspaces | Refusées par défaut | P3 / décision de plateforme | Nécessite un modèle explicite d'identité et d'autorisation entre scopes |
| Navigation masquée sur une extrémité | Différée | P3 | Projection d'API/UI sans effet sur les liens ni l'intégrité |

## 11. Scénarios de validation

Dans le tableau, « côté A » et « côté B » donnent la quantité de l'extrémité opposée liée par enregistrement de ce côté. Les contraintes marquées `Record Engine` ne sont pas garanties par le Metadata Engine actuel.

| Domaine / cas | Objets et relations | Multiplicités / contraintes | Comportement attendu et difficulté |
| --- | --- | --- | --- |
| CRM — compte et contacts | `Account` — `Contact` | Account `0..*` Contacts ; Contact `0..1` Account | Un contact peut être sans compte ; unicité et scope workspace ; filtrage des contacts par compte |
| CRM — opportunité et produits | `Opportunity` — `OpportunityLine` — `Product` | Une ligne a exactement une opportunité et un produit ; chaque parent a `0..*` lignes | Ligne porte quantité, prix et remise ; paire unique selon la politique produit ; total calculé sans N:N enrichi opaque |
| RH — supervision | `Employee.manager` / `Employee.reports` | Employee `0..1` manager ; manager `0..*` reports | Même objet aux deux extrémités ; interdire self-link et cycles ; mettre à jour la hiérarchie transactionnellement |
| Projet — adhésion | `Employee` — `ProjectMembership` — `Project` | Membership a exactement un Employee et un Project ; chaque participant a `0..*` memberships | `role`, dates, allocation 0–100 ; unicité de membership active par paire/période demande une contrainte composée |
| Finance — facture et paiement | `Invoice` — `Payment` | Invoice `0..*` Payments ; Payment exactement une Invoice | Montant positif et devise compatible ; suppression d'une facture payée restreinte ; plusieurs paiements partiels permis |
| Finance — écriture comptable | `JournalEntry` — `JournalLine` | Entry `1..*` Lines ; Line exactement une Entry | Débits/crédits équilibrés par écriture ; le minimum et l'agrégat se valident au commit, pas par `NOT NULL` seule |
| Inventaire — solde par lieu | `StockBalance` — `Warehouse` et `Product` (objet associatif) | Chaque balance exactement un Warehouse et un Product ; chaque participant `0..*` balances | Unicité composée produit/entrepôt/lot/bin ; concurrence sur quantité ; ajustement atomique requis |
| Industrie — nomenclature | `Product` — `ComponentLine` — `Product` | ComponentLine exactement un parent et un composant ; produit `0..*` lignes | Quantité et période d'effet sur la ligne ; interdire le cycle du graphe de composants ; calcul de profondeur borné |
| Organisation — unités | `OrganizationUnit.parent` / `children` | Unité `0..1` parent ; parent `0..*` enfants | Arbre dans le workspace ; prévenir cycles et références entre organisations ; déplacement de sous-arbre transactionnel |
| Logistique — expédition | `Shipment` — `ShipmentLine` — `OrderLine` | Shipment `1..*` Lines ; chaque ligne exactement un Shipment et une OrderLine | Quantités expédiées cumulées ne dépassent pas commandées ; validation agrégée concurrente |
| Collaboration — dépendances de tâches | `TaskDependency` entre deux `Task` | Chaque dépendance exactement une tâche précédente et une suivante ; tâches `0..*` dépendances | Type `finish_to_start`, délai ; cycle éventuellement interdit selon configuration ; objet associatif porte les attributs |
| Activité polymorphe | `Activity` liée à `Customer`, `Order` ou `Project` | Une Activity a exactement une cible d'une union fermée | Le modèle actuel peut utiliser trois relations explicites ; une vraie union polymorphe exige garantie de type/FK pour chaque cible |
| Industrie — réservation machine | `MachineReservation` reliée à `Machine` et `WorkOrder` | Chaque réservation exactement une Machine et un WorkOrder | Début < fin et périodes sans chevauchement pour machine ; contraintes temporelles et concurrence spécifiques |

Ces scénarios vérifient que le contrat n'est pas ajusté uniquement au CRM. Ils imposent aussi de séparer les contraintes de lien des validations de champs et des invariants agrégés propres au domaine.

## 12. Décisions proposées

1. Garder une définition logique unique par relation binaire, avec deux extrémités nommées ; ne pas créer deux lignes réciproques éditables.
2. Traiter les extrémités comme des valeurs du même agrégat au départ, sans table `RelationEndpoint` obligatoire.
3. Définir les cardinalités par `min/max` à chaque extrémité. Garder `ONE_TO_ONE`, `ONE_TO_MANY`, `MANY_TO_ONE` et `MANY_TO_MANY` comme formats compatibles ou projections dérivées, non comme unique représentation sémantique.
4. Remplacer `required` par un minimum explicite par extrémité ; traduire l'ancien booléen sur A uniquement comme règle de compatibilité déclarée.
5. Unifier le namespace de noms des champs et extrémités au sein d'un objet.
6. Rester dans le même workspace par défaut et rendre les deux références typées et contraintes en base au niveau Record.
7. Utiliser une relation N:N simple seulement quand elle n'a aucun attribut propre ; sinon créer un objet associatif.
8. Garder `RESTRICT` comme suppression par défaut. Nommer explicitement le côté touché et distinguer `DETACH` de la suppression des Records référents.
9. Ne pas introduire de polymorphisme ouvert, de relation conditionnelle générique, de relation temporelle ou d'historique complet dans la première capacité exécutable.
10. Traiter la version courante comme contrôle optimiste ; décider du versionnement publié lorsque des Records consomment le schéma.

## 13. Questions à ratifier avant l'implémentation du Record Engine

- Les minima supérieurs à 1 et les maxima finis supérieurs à 1 sont-ils nécessaires dans la première version exécutable, ou les enregistrerons-nous uniquement après activation d'une capacité correspondante ?
- La règle de compatibilité `required -> min(A)=1` reflète-t-elle le sens attendu des définitions historiques ?
- Les relations réciproques doivent-elles être exposées toutes les deux par défaut aux APIs et aux outils, ou certaines ont-elles besoin d'une navigation masquée ?
- Les relations personnalisées vers les objets système sont-elles ouvertes à tous les types d'objets système ou à une liste de cibles autorisées ?
- Quel profil de Record ID permettra des FK composites par workspace et type si les Records sont répartis entre tables physiques ?
- Les statuts brouillon/publié des Records et des définitions seront-ils requis au lancement du Record Engine ?
- Quels invariants hiérarchiques doivent être natifs (`acyclic`, parent unique) et lesquels relèvent des règles métier ?
- Une future union polymorphe doit-elle s'appuyer sur un registre d'identité de Records partagé ou sur des branches de stockage typées ?

Ces réponses sont des décisions nécessaires avant de promettre des garanties au Record Engine. Elles ne bloquent pas la conservation du modèle actuel en catalogue de métadonnées.

## 14. Évolution progressive

1. **Contrat de métadonnées** : conserver les IDs et données existants, définir le sens des deux noms et documenter la conversion de l'ancien `required`. Valider les objets, workspaces, names et bornes.
2. **Profil relationnel de base du Record Engine** : implémenter `0..1`, `1..1`, `0..*`, `1..*`, références simples et table de liens N:N, avec FK, unicité, scope et validation transactionnelle.
3. **Objets associatifs et hiérarchies** : utiliser le système d'objets existant pour les liens enrichis ; ajouter les contrôles de cycle uniquement aux relations déclarées acycliques.
4. **Changements de schéma pilotés** : refuser les changements incompatibles sans plan, valider les données, appliquer une migration atomique et publier une révision consommable.
5. **Capacités avancées à la demande** : unions polymorphes fermées, contraintes de degré arbitraires, périodes temporelles, navigation masquée et références partagées après décisions d'architecture et tests de charge/concurrence.

À chaque phase, l'API doit exposer la différence entre une valeur déclarée, une capacité activée et une contrainte effectivement garantie. Une capacité future ne doit jamais être présentée comme déjà exécutable.

## 15. Documents connexes

- [Analyse du modèle et preuves tirées du code](./METADATA_RELATION_MODEL_ANALYSIS.md)
- [Rapport de durcissement](./METADATA_ENGINE_HARDENING_REPORT.md)
- [Modèle de domaine actuel](./METADATA_DOMAIN_MODEL.md)
- [Persistance PostgreSQL actuelle](./METADATA_PERSISTENCE.md)
- [Décisions d'architecture existantes](../../decisions/METADATA_ENGINE_ARCHITECTURE_DECISIONS.md)
