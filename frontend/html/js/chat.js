function initChatGlobals() {
  mostRecent = new Date().getTime() - 86400000; // One Day Ago
  chatQueue = [ ];
  CHAT_QUEUE_MAX_LENGTH = 150;
  lastReadRow = 0;
}

// Chat text is never interpreted as HTML. The only things the renderer
// recognises are numeric character references (what parseEmoji writes) and
// the [[sloth:ALPHA]] marker, which becomes a button that starts a sloth
// drill in the viewer's selected lexicon. Everything else is text.
var CHAT_ENTITY_RE = /^&#(?:x([0-9a-fA-F]{1,6})|([0-9]{1,7}));/;
var CHAT_SLOTH_RE = /^\[\[sloth:([A-Za-z?]{1,20})\]\]/;

function appendSlothButton(parent, alpha) {
  var btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'chatSlothLink';
  btn.setAttribute('data-sloth-alpha', alpha);
  btn.title = 'Open a Sloth drill for ' + alpha;
  btn.textContent = alpha;
  parent.appendChild(btn);
}

function renderChatText(parent, raw) {
  var text = (raw === null || raw === undefined) ? '' : String(raw);
  var i = 0;
  while (i < text.length) {
    var ch = text.charAt(i);
    if (ch === '[') {
      var slothMatch = CHAT_SLOTH_RE.exec(text.slice(i));
      if (slothMatch) {
        appendSlothButton(parent, slothMatch[1].toUpperCase());
        i += slothMatch[0].length;
        continue;
      }
    } else if (ch === '&') {
      var entityMatch = CHAT_ENTITY_RE.exec(text.slice(i));
      if (entityMatch) {
        var cp = entityMatch[1] !== undefined
          ? parseInt(entityMatch[1], 16)
          : parseInt(entityMatch[2], 10);
        if (cp >= 0 && cp <= 0x10FFFF && !(cp >= 0xD800 && cp <= 0xDFFF)) {
          parent.appendChild(document.createTextNode(String.fromCodePoint(cp)));
          i += entityMatch[0].length;
          continue;
        }
      }
    }
    // Batch ordinary text up to the next possible matcher start.
    var next = text.length;
    var bracket = text.indexOf('[', i + 1);
    var amp = text.indexOf('&', i + 1);
    if (bracket !== -1 && bracket < next) { next = bracket; }
    if (amp !== -1 && amp < next) { next = amp; }
    parent.appendChild(document.createTextNode(text.slice(i, next)));
    i = next;
  }
}

$(document).on('click', 'button.chatSlothLink', function (e) {
  e.preventDefault();
  if (typeof initSloth === 'function') {
    initSloth(this.getAttribute('data-sloth-alpha'));
  }
});

function startChat () {
  if (!document.getElementById("pan_2")) {
    initChatGlobals();
    panelData = {
          "contentClass" : "panelContentDefault",
          "title": "Chat",
          "minimizeObject": "chatRegion",
          "closeButton": false,
          "refreshButton" : false,
          "tooltip": "<p>Something helpful will go here.</p>"
          };
    generatePanel(2,panelData,"rightArea");
    var linkNote = document.createElement("div");
      linkNote.id = "linkNote";
      linkNote.className+= " linkNote";
      linkNote.innerHTML="To keep track of the latest changes and report any problems, please visit our page on Facebook <a href='https://www.facebook.com/groups/xerafin/' target='_blank'>[link]</a>";
    var userDisplayArea = document.createElement("div");
      userDisplayArea.id = "userDisplayArea";
      userDisplayArea.className+= " chatActiveUsers";
    var chatDisplayBox = document.createElement("div");
      chatDisplayBox.id = "chatDisplayBox";
      chatDisplayBox.className+=' well well-sm pre-scrollable';
      chatDisplayBox.style.maxWidth='100%';
    var chatInputBox = document.createElement('div');
      chatInputBox.className+=' input-group';
      chatInputBox.style.margin = '10px 0px 10px 0px';
    var chatInputAddon = document.createElement('span');
      chatInputAddon.className += 'input-group-addon primary steelRowed';
      chatInputAddon.innerHTML = '<i class="glyphicon glyphicon-comment" style="color:#fff;"></i>';
    var chatBox = document.createElement("input");
        /*chatBox.type = "text";*/
      chatBox.className+=' form-control chatInput';
      chatBox.id = "chatBox";
      chatBox.style.background='inherit';
    var chatRegion = document.createElement("div");
      chatRegion.id='chatRegion';
    var chatDisplayTable = document.createElement("div");
      chatDisplayTable.id = 'chatTable';
      chatDisplayTable.classname += ' chatTable';
    var chatServerTime = document.createElement("div");
      chatServerTime.id = 'chatServerTime';
      chatServerTime.className+=' updateTime';
    var chatNotice = document.createElement("div");
      chatNotice.id = "chatNotice";
      chatNotice.className += " chatNotice";
      chatNotice.setAttribute("role", "status");
      chatNotice.setAttribute("aria-live", "polite");
      chatNotice.hidden = true;
    $(chatInputBox).append(chatInputAddon, chatBox);
    $('#content_pan_2').append(linkNote,userDisplayArea,chatRegion,chatServerTime);
    $('#chatRegion').append(chatInputBox, chatNotice, chatDisplayBox);
    $('#chatDisplayBox').append(chatDisplayTable);
    //$('#chatBox').on( 'keydown keyup paste',function(e) {
    //  $('#chatBox').find('br, button').remove();
    //  $('#chatBox').find('div, span, script, table, tr, td, th, tbody, thead, tfoot').replaceWith(function() { return $(this).contents(); });
    //  $('#chatBox').find('img').css('height','25px');
    //});
    var chatSubmitting = false;
    chatBox.addEventListener("keypress", function(e) {
        if (e.which === 13 && !chatSubmitting && $(this).val().trim()) {
           var chatInput = $(this);
           var rawText = chatInput.val();
           var chatContent = parseEmoji(rawText);
           chatSubmitting = true;
           submitChat(chatContent).then(function(result) {
              chatSubmitting = false;
              if (result.ok && chatInput.val() === rawText) {
                chatInput.val("");
              }
           }, function() {
              chatSubmitting = false;
           });
        } });
    $('#chatBox').keypress("m",function(e) {
      if(e.ctrlKey)
      $(this).val("");
    });
  }
  getInitChats();
  getLoggedInUsers();
}

function getLoggedInUsers() {
  fetchWithAuth("getLoggedInUsers", { method: "GET" })
    .then(response => {
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return response.json();
    })
    .then(responseData => {
      displayLoggedInUsers(responseData);
    })
    .catch(error => {
      console.error("Error getting users:", error);
    });
}

function getActiveUserDimensions (pRW,pW,uLL,aRows,mRows,mPW){
        var result = {};
        if ((uLL*pW > pRW) && (pW>mPW)) {
                var x=getActiveUserDimensions(pRW,pW-1,uLL,aRows,mRows,mPW);
                result = {rows: x.rows, picWidth: x.picWidth};
                }
        else {
                if ((aRows<mRows) && (uLL*pW > pRW*aRows)){
                        var x=getActiveUserDimensions(pRW,pW,uLL,aRows+1,mRows,mPW);
                        result = {rows: x.rows, picWidth: x.picWidth};
                }
                else {result = {rows: aRows, picWidth: pW};}
        }
        return result;
}

function displayUserArray (userList) {
   $('#userDisplayArea').html("");
   var activeUserContainer = document.createElement('div');
   var activeUserHeading = document.createElement('div');
   var userDisplayTable = document.createElement("table");
   var userDisplayTableBody = document.createElement("tbody");
   $('#userDisplayArea').append(activeUserHeading);
   activeUserHeading.className+= " activeUserHeading";
   activeUserHeading.id= "activeUserHeading";
   var widths=getActiveUserDimensions ($('#activeUserHeading').width(),50,userList.length,1,3,30);
   activeUserHeading.innerHTML = "<span class='userNumber'>"+userList.length+'</span> active users';
   userDisplayTable.className+= " chatActiveUsers";
   activeUserContainer.className+= " chatActiveUsersContainer";
   if (userList.length!==0){
       var maxPics = Math.ceil(($('#activeUserHeading').width()-(widths.picWidth-1))/widths.picWidth);
       if (usersArray.length<=(maxPics*widths.rows)){maxPics=Math.ceil(usersArray.length/widths.rows);}
       var userRow= [];
       for (var z=0;z<(widths.rows);z++) {
        userRow[z] = document.createElement("tr");
        userRow[z].id= 'userRow';
        userRow[z].style.width = Math.min(widths.picWidth*userList.length,$('#activeUserHeading').width()-(widths.picWidth+1));
        userDisplayTableBody.appendChild(userRow[z]);
        for (var y=z*maxPics;(y<usersArray.length) && (y<((z+1)*maxPics));y++) {
            var userCell = document.createElement("td");
            if ((y==(maxPics*widths.rows)-1) && (usersArray.length>(maxPics*widths.rows))){
              userCell.style.background="#45CCCC";
              userCell.style.width=widths.picWidth+'px';
              userCell.innerHTML="+"+(usersArray.length-y);
              userCell.style.fontSize='1.1em';
              userCell.style.textAlign='center';
            }
            else {
                userCell.style.width=widths.picWidth+'px';
                userCell.textAlign = 'left';
                var userPic = gGetPlayerPhoto(userList[y].photo,"activeUserImg"+z,"images/unknown_player.gif");
                userPic.className+=' activePic';
                userPic.style.height=widths.picWidth+'px';
                userPic.title = userList[y].name;
                userCell.appendChild(userPic);
            }
            userRow[z].appendChild(userCell);
        }
       }
    }
  $(userDisplayTable).append(userDisplayTableBody);
    activeUserContainer.appendChild(userDisplayTable);
    userDisplayArea.appendChild(activeUserContainer);
}
function displayLoggedInUsers(response, responseStatus) {
   if (response) usersArray = response;
   else usersArray = [ ];
   displayUserArray(usersArray);
}

function getInitChats() {
  var d = { mostRecent: mostRecent };
  fetchWithAuth("getChatsInit", {
    method: "POST",
    body: JSON.stringify(d)
  })
    .then(response => {
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return response.json();
    })
    .then(responseData => {
      displayChats(responseData);
    })
    .catch(error => {
      console.error("Error: chats could not be updated.", error);
      setTimeout(updateChats, 3000);
    });
}

function updateChats() {
  keycloak.updateToken(30).then(function() {
    var d = { rownum: lastReadRow };

    // Get logged in users first
    getLoggedInUsers();

    // Then fetch updated chats
    fetchWithAuth("getChats", {
      method: "POST",
      body: JSON.stringify(d)
    })
      .then(response => {
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        return response.json();
      })
      .then(responseData => {
        displayChats(responseData);
      })
      .catch(error => {
        console.error("Error: chats could not be updated.", error);
        setTimeout(updateChats, 5000);
      });

  }).catch(function() {
    console.error('Failed to refresh token');
  });
}

function createPicCol (data, ident, pare){
  var theCol = document.createElement("div");
  var picWrap = document.createElement("div");
  var pic = document.createElement("img");
  var chatDateUnder = document.createElement("div");
  var chatDate = new Date(data.chatDate);
  var metalStyle = ['One', 'Two', 'Three'];
  theCol.id=ident;
  theCol.className+=' chatInfoCol';
  picWrap.className+=' chatInfoWrapper';
  picWrap.className+=' metalB'+metalStyle[getRandomInt(3)];
  pic.className+=' chatPic';
  pic.title = data.name;
  pic.src = data.photo;
    if (data.name=='Xerafin') {pic.className+=' chatPicBroadcastX';}
  chatDateUnder.className+=' chatDateUnder';
  chatDateUnder.textContent = chatDate.getHours() + ':' + (chatDate.getMinutes() < 10 ? '0' : '') + chatDate.getMinutes();
  chatDateUnder.title = chatDate.getHours() + ':' + (chatDate.getMinutes() < 10 ? '0' : '') + chatDate.getMinutes() + ':' + (chatDate.getSeconds() < 10 ? '0' : '') + chatDate.getSeconds();
  $(picWrap).append(pic,chatDateUnder);
  $(theCol).append(picWrap);
  $('#'+pare).append(theCol);
}

function createChatCol (data, ident, pare){
  var theCol = document.createElement('div');
  var chatWrapper = document.createElement('div');
  var nameDiv = document.createElement('div');
  var chatDiv = document.createElement('div');
  nameDiv.className+=' chatTextName';
  chatDiv.className+=' chatTextCol';
  theCol.id=ident;
  theCol.className+=' chatTextColWrapper';
  $('#'+pare).append(theCol);
  chatWrapper.className+=' chatTextWrapper';
  if (data.chatUser==keycloak.tokenParsed.sub){nameDiv.className+=' chatTextNameMe';chatWrapper.style.cssFloat='left';}
  else {chatWrapper.style.cssFloat='right';}
  $(theCol).append(chatWrapper);
  nameDiv.textContent = data.name == null ? '' : data.name;
  renderChatText(chatDiv, data.chatText);
  $(chatWrapper).append(nameDiv,chatDiv);
}

function createXeraCol (data, ident, pare){
  var theCol = document.createElement('div');
  var xeraBroadcast = document.createElement('div');
  var xeraOuter = document.createElement('div');
  xeraOuter.className+=' chatXeraBroadcastOuter';
  theCol.className+=' chatTextColWrapperTwo';
  theCol.id = ident;
  $("#"+pare).append(theCol);

  xeraBroadcast.className+=' chatXeraBroadcastInner Absolute-Center';
  renderChatText(xeraBroadcast, data.chatText);
  $(xeraOuter).append(xeraBroadcast);
  $(theCol).append(xeraOuter);
}

function createChatRow (data, ident, pare){
  var theRow = document.createElement('div');
  theRow.id = ident;
  theRow.className+=' chatRow';
  $('#'+pare).append(theRow);
  createPicCol (data, 'chatImg'+data.chatDate+"_"+getRandomInt(1000000), theRow.id);
  if (data.name != 'Xerafin') {
    createChatCol(data, "chat"+data.chatDate+"_"+getRandomInt(1000000), ident);
  }
  else {
    createXeraCol(data, "chatXera"+data.chatDate+"_"+getRandomInt(1000000), ident);
  }
}

function displayChats (response, responseStatus) {
  var newChats = response[0];
  var expiredChats = [ ];
  var serverTime = new Date (response[2]);
  var timeOutput;
  try {timeOutput=serverTime.toLocaleTimeString('en-GB', {hour: "numeric", minute: "numeric", timeZone: "UTC"});}
  catch (e){timeOutput = "UTC";}
  $('#chatServerTime').html("Server Time:"+ timeOutput);
  lastReadRow = response[1];

  document.getElementById('chatTable').innerHTML="";
  $('#chatDisplayBox').css('border', '1px solid #000');
  for (var x=0; x<newChats.length;x++) {
    if (newChats[x].expire)
    expiredChats.push(newChats[x]);
    else
    chatQueue.push(newChats[x]);
     // the DB query orders these ascending by time stamp
     mostRecent = newChats[x].chatDate;
  }
  var y = chatQueue.length;
  for (var x=CHAT_QUEUE_MAX_LENGTH;x<y;x++)
    chatQueue.shift();
//////////////
chatQueueLoop:
//////////////
  for (x=chatQueue.length-1;x>=0;x--) {
    // has this been expired?
    for(var i=0;i<expiredChats.length;i++) {
      if (chatQueue[x].chatDate == expiredChats[i].chatDate &&
        chatQueue[x].chatUser == expiredChats[i].chatUser) {
        delete chatQueue[x];
        continue chatQueueLoop;
      }
    }
    createChatRow (chatQueue[x], 'chatRow'+chatQueue[x].chatDate+'_'+getRandomInt(1000000), 'chatTable');
  }
  chatQueue = chatQueue.filter(function (e){return e;}); // remove deleted values from the array
  updateChats();
}

function showChatNotice(message) {
  var notice = document.getElementById("chatNotice");
  if (!notice) { return; }
  notice.textContent = message;
  notice.hidden = false;
}

function clearChatNotice() {
  var notice = document.getElementById("chatNotice");
  if (!notice) { return; }
  notice.textContent = "";
  notice.hidden = true;
}

function readChatRejection(response) {
  if (typeof response.json !== "function") {
    return Promise.resolve(null);
  }
  return Promise.resolve()
    .then(function () { return response.json(); })
    .then(function (body) {
      if (body && typeof body.error === "string" && body.error.trim() !== "") {
        return body.error;
      }
      return null;
    })
    .catch(function () { return null; });
}

function submitChat(message) {
   var d = { chatText: message };
   clearChatNotice();
   return fetchWithAuth("submitChat", {method:"POST", body:JSON.stringify(d)})
   .then(function (response) {
      if (response.ok) {
        return { ok: true };
      }
      if (response.status === 400) {
        return readChatRejection(response).then(function (error) {
          var notice = error === null
            ? "Your message was not sent (HTTP 400)"
            : "Your message was not sent: " + error;
          showChatNotice(notice);
          return { ok: false, status: 400, error: error };
        });
      }
      var statusText = typeof response.status === "number"
        ? "HTTP " + response.status
        : "request failed";
      showChatNotice("Your message was not sent (" + statusText + ")");
      console.error("Error submitting chat:", statusText);
      return { ok: false, status: response.status };
   })
   .catch(function (error) {
      console.error("Error submitting chat:", error);
      showChatNotice("Your message was not sent (network error)");
      return { ok: false };
   });
}
