// Bump on every release so browsers fetch fresh copies of deployed scripts
// and the script config instead of serving stale caches.
const XERAFIN_JS_VERSION = '20261221';

XScripts.prototype = {
    constructor: XScripts,
    loadScript: function(d){
      let self=this;
      return new Promise(resolve =>  {
        let path = 'js/' + d.title + ".js?v=" + XERAFIN_JS_VERSION;
        $.getScript(path)
        .then(
          function(data,textStatus){
            if (self.logged){xerafin.error.log.add(d.title + " script loaded",'HTTP');}
            resolve(true);
          }
        );
      });
    },
    loadGroup: async function(group){
      let self = this;
      let f = new Array();
      $.ajaxSetup({cache:true});
      group.files.forEach(function(elem,index){
        // Feature-gated scripts are not requested at all while their flag is off.
        if (elem.feature && !(window.xerafinFeatures && window.xerafinFeatures.enabled(elem.feature))) {
          return;
        }
        f.push(self.loadScript(elem));
      });
      return new Promise(resolve => {
        Promise.all(f).then((values) => {
          $.ajaxSetup({cache:false});
        if (self.logged){xerafin.error.log.add(group.group + " script group loaded",'HTTP');}
          resolve(true);
        });
      })
    },
    load: async function(current){
      let group = await this.loadGroup(this.files[current]);
      if (group) {
        if (current < this.files.length - 1) {
          let x = await this.load(current+1);
          if (x) {
            return new Promise (resolve => {resolve(true);})
          }
        }
        else {
          if (self.logged){xerafin.error.log.add("All scripts loaded successfully");}
          return new Promise (resolve => {resolve(true);})
        }
      }
    },
    get: async function(){
      let self=this;
      return new Promise (resolve => {
        if (this.logged) {
            xerafin.error.log.add("Downloading Required Scripts","HTTP");
        }
        $.get(this.path + '?v=' + XERAFIN_JS_VERSION, async function(response) {
//        $.ajax({
//          method: "POST",
//          url: this.path,
//          data: JSON.stringify({'status': this.logged}),
//          success: async function(response, responseStatus) {
            self.data = JSON.parse(response);
            if (self.logged) {
              self.files = self.data.scripts;
            }
            else {self.files = self.data.preload;}

            let x = await self.load(0);
            if (x) {resolve(true);}
//          },
//          error: function(jqXHR, textStatus, errorThrown) {
//            xerafin.error.log.add("Error whilst generating scripts! "+jqXHR.status,"error");
        });
      });
    }
}
function XScripts (data = {}){
  this.logged = data.logged || false;
  this.path = data.path || "/JSON/config/configClient.xerf";
}
