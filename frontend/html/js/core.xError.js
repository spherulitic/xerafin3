XErrorLog.prototype = {
	constructor: XErrorLog,
	init: function(){
		this.content = document.createElement('div');
		$(this.content).css({'text-align':'left','font-size':'0.75em'});
		this.data = new Array();
		this.add("Log Initiated",'comment');
	},
	getTimeTaken: function(t){
		let tArray = [86400000,3600000,60000,1000,1];
		let tText = ['d:','h:','m:','s:','ms'];
		let tD = t;
		let tStr ="";
		tText.forEach(function(v,i){
			let tVal = Math.floor(tD/tArray[i]);
			if (t>=tArray[i]){tStr+=tVal+tText[i];}
			tD = tD-(tVal*tArray[i]);
		});
		return tStr;
	},
	drawTableRow: function(d){
		let a = new Object();
		a = {
			'comment': {'font-style':'italic','color':'green'},
			'HTTP': {'color':'skyblue'},
			'JSON': {'color':'#ccc','word-break':'break-all'},
			'error': {'color':'red','font-weight':'bold'},
			'value': {'color':'yellow'},
			'old': {'color':'#999','font-style':'italic'},
			'action': {'color':'cyan','font-style':'italic'},
			'event': {'color':'orange','font-style':'italic'}
		}
		if (typeof a[d.type]==='undefined'){d.type = 'comment';}
		let x = document.createElement('tr');
		$(x).css(a[d.type])
		$(x).css({'border-bottom':'1px solid #555','min-width':'99%','width':'99%'});
		$(x).prop({'data-type': d.type});

		let y = document.createElement('td');
		$(y).html(this.getTimeTaken(d.time));
		$(y).css({'padding-right':'1%','min-width':'17%','width':'17%'});
		let z = document.createElement('td');
		$(z).css({'width':'80%','min-width':'80%'});
		$(z).html(d.text);
		$(x).append(y,z);
		if (!this.show[d.type]){$(x).hide();}
		return x;
	},
	append: function(v){
		$(this.table).append(this.drawTableRow(v));
	},
	removeFirst: function(){
		$(this.table).children().eq(0).remove();
	},
	insert:function(d){
		this.data = d;
		this.draw();
	},
	draw: function(){
		let self=this;
		$(this.content).html('');
		this.table = document.createElement('table');
		$(this.table).css({'width':'99%'});
		this.data.forEach(function(v,i){
			if (self.show[v.type]){
				$(self.table).append(self.drawTableRow(v));
			}
		});
		$(this.content).append(this.table);
	},
	updateStates: function(obj){
		this.show = obj;
		this.draw();
	},
	add: function(x,type){
		if (type==='JSON'){x = JSON.stringify(x);}
		let y = {
			'time': Date.now() - this.started,
			'type':type,
			'text':" "+x
		}
		this.data.push(y);
		this.count++;
		this.append(y);
		if (this.data.length>this.maxLength) {
			let x = this.data.slice(Math.max(this.data.length - this.maxLength, 0));
			this.removeFirst();
			this.data = x;
		}
		this.draw();
	},
	output: function(){
		return this.content;
	}
}
function XErrorLog(data={}){
	this.maxLength = data.maxLength || 100;
	this.show = {'comment':true,'HTTP':true,'error':true,'JSON':true,'old':true,'value':true,'action':true,'event':true}
	if (typeof data.show!=='undefined'){
		Object.entries(data.show).forEach(function([i,v]){
			if (typeof this.show[i]!=='undefined'){this.show[i] = v;}
		});
	}
	this.count= 0;
	this.started = Date.now();
	this.init();
}

XError.prototype = {
	constructor: XError,
	init: function(){
		this.log = new XErrorLog({'maxLength':'200'});
	},
	buildError: function(e,f,g,h,i){
		let x;
		let y;
		let z;
		typeof h!=='undefined' ? y = ','+h : y = '';
		if (typeof i==='object' && i!==null) {
			(typeof i.stack==='string') ? z = " Stack Trace: "+i.stack : z = "Error: "+i;
		}
		else {
			z = "";
		}
		x = e+" in "+f+" at "+g+y+z;
		return x;
	},
	newError: function(e,f,g,h,i){
		this.error = this.buildError(e,f,g,h,i);
		this.log.add(this.error,'error');
	}
}
function XError(){
	let self=this;
	addEventListener('error', e => {
		const { message,source,lineno,colno,error } = e;
		self.newError(message, source, lineno, colno, error);
	});
	this.init();
}
